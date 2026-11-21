import {
  VerificationException,
  VerificationStatus,
} from "@apple/app-store-server-library";
import { z } from "zod";
import { ApiError, errors, ownerLock } from "../core.js";
import { settlePurchase } from "./settlement.js";
import { saveSchema } from "../game/save.js";
import type { App } from "../http.js";
import { requireSession } from "../sessions.js";
import {
  loadPurchaseVerifier,
  purchaseEnvironment,
  validatePurchase,
} from "./apple.js";

const record = z.object({
  transaction_id: z.string(),
  product_id: z.string(),
  gems: z.number().int(),
  purchased_at: z.iso.datetime(),
  status: z.enum(["pending", "credited", "refunded"]),
});

export const registerPurchases = (app: App) => {
  const environment = purchaseEnvironment.parse(
    app.config.APP_STORE_PURCHASE_ENVIRONMENT,
  );
  let verifier: ReturnType<typeof loadPurchaseVerifier> | undefined;
  const enabled = () =>
    app.config.APP_STORE_PURCHASE_SETTLEMENT_ENABLED &&
    Boolean(app.config.APP_STORE_PURCHASE_ROOT_PATH) &&
    (app.config.API_URL === "https://api.masterland.app"
      ? environment === "Production"
      : environment === "Sandbox");
  const getVerifier = () => {
    verifier ??= loadPurchaseVerifier(
      app.config.APP_STORE_PURCHASE_ROOT_PATH,
      environment,
    ).catch(() => {
      verifier = undefined;
      throw new ApiError("provider_unavailable");
    });
    return verifier;
  };
  app.get(
    "/v1/purchases/status",
    {
      schema: {
        response: {
          200: z.object({ environment: purchaseEnvironment.nullable() }),
        },
      },
    },
    async () => {
      if (!enabled()) return { environment: null };
      return getVerifier().then(
        () => ({ environment }),
        () => ({ environment: null }),
      );
    },
  );
  app.get(
    "/v1/purchases",
    { schema: { response: { 200: z.array(record), ...errors } } },
    async (request) => {
      const session = await requireSession(app, request);
      if (session.kind !== "registered") throw new ApiError("forbidden");
      const rows =
        await app.db`select transaction_id, product_id, gems, purchased_at,
      case when refunded_at is not null then 'refunded' when credited_at is not null then 'credited' else 'pending' end as status
      from app_store_purchases where user_id=${session.userID} and environment=${environment}
      order by purchased_at desc, transaction_id desc limit 100`;
      return rows.map((row) =>
        record.parse({ ...row, purchased_at: row.purchased_at.toISOString() }),
      );
    },
  );
  app.post(
    "/v1/purchases/settle",
    {
      schema: {
        body: z
          .object({
            transaction_id: z.string().regex(/^\d{1,32}$/),
            expected_revision: z.number().int().nonnegative(),
          })
          .strict(),
        response: {
          200: z.discriminatedUnion("kind", [
            z.object({
              kind: z.literal("credited"),
              revision: z.number().int().positive(),
              payload: saveSchema,
            }),
            z.object({
              kind: z.literal("conflict"),
              revision: z.number().int().nonnegative(),
            }),
          ]),
          ...errors,
        },
      },
    },
    async (request) => {
      const session = await requireSession(app, request);
      if (session.kind !== "registered") throw new ApiError("forbidden");
      if (!enabled()) throw new ApiError("disabled");
      await getVerifier();
      return app.db.begin((tx) =>
        settlePurchase(
          tx,
          session.userID,
          environment,
          request.body.transaction_id,
          request.body.expected_revision,
        ),
      );
    },
  );
  app.post(
    "/v1/purchases/verify",
    {
      schema: {
        body: z
          .object({ signed_transaction: z.string().min(32).max(24_000) })
          .strict(),
        response: { 200: z.object({ accepted: z.literal(true) }), ...errors },
      },
    },
    async (request) => {
      const session = await requireSession(app, request);
      if (session.kind !== "registered") throw new ApiError("forbidden");
      if (!enabled()) throw new ApiError("disabled");
      const apple = await getVerifier();
      const payload = await apple
        .verifyAndDecodeTransaction(request.body.signed_transaction)
        .catch((error: unknown) => {
          if (
            error instanceof VerificationException &&
            error.status === VerificationStatus.RETRYABLE_VERIFICATION_FAILURE
          )
            throw new ApiError("provider_unavailable");
          throw new ApiError("validation");
        });
      const purchase = validatePurchase(payload, session.userID, environment);
      await app.db.begin(async (tx) => {
        await ownerLock(tx, session.userID);
        const [inserted] = await tx`insert into app_store_purchases
        (environment, transaction_id, user_id, product_id, gems, purchased_at)
        values (${environment}, ${purchase.transactionId}, ${session.userID}, ${purchase.productId}, ${purchase.gems}, ${new Date(purchase.purchaseDate)})
        on conflict do nothing returning user_id`;
        if (inserted) return;
        const [existing] =
          await tx`select user_id, product_id from app_store_purchases
        where environment=${environment} and transaction_id=${purchase.transactionId}`;
        if (
          existing?.user_id !== session.userID ||
          existing.product_id !== purchase.productId
        )
          throw new ApiError("forbidden");
      });
      return { accepted: true as const };
    },
  );
};
