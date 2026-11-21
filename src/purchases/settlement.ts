import { z } from "zod";
import { ApiError, ownerLock, uuid, type Executor } from "../core.js";
import { writeSave } from "../cloud.js";
import { saveSchema, type Save } from "../game/save.js";
import type { purchaseEnvironment } from "./apple.js";

export const creditPurchase = (save: Save, gems: number) => {
  const gemsAfter = save.gems + gems;
  const creditTotal = (save.appStoreCreditTotal ?? 0) + gems;
  if (!Number.isSafeInteger(gemsAfter) || !Number.isSafeInteger(creditTotal))
    throw new ApiError("validation");
  return { ...save, gems: gemsAfter, appStoreCreditTotal: creditTotal };
};

export const settlePurchase = async (
  tx: Executor,
  owner: string,
  environment: z.infer<typeof purchaseEnvironment>,
  transactionID: string,
  revision: number,
) => {
  await ownerLock(tx, owner);
  const [purchase] =
    await tx`select gems, credited_at, refunded_at from app_store_purchases
    where environment=${environment} and transaction_id=${transactionID} and user_id=${owner} for update`;
  if (!purchase) throw new ApiError("not_found");
  if (purchase.refunded_at) throw new ApiError("conflict");
  const [current] =
    await tx`select revision, payload from game_saves where user_id=${owner}`;
  if (!current) return { kind: "conflict" as const, revision: 0 };
  const currentRevision = Number(current.revision);
  const save = saveSchema.parse(current.payload);
  if (purchase.credited_at)
    return {
      kind: "credited" as const,
      revision: currentRevision,
      payload: save,
    };
  if (currentRevision !== revision)
    return { kind: "conflict" as const, revision: currentRevision };
  const gems = z
    .union([z.literal(100), z.literal(250), z.literal(600), z.literal(1500)])
    .parse(purchase.gems);
  const credited = creditPurchase(save, gems);
  const result = await writeSave(tx, owner, revision, uuid(), credited, gems);
  if (result.kind !== "saved")
    return { kind: "conflict" as const, revision: result.revision };
  await tx`update app_store_purchases set credited_at=now()
    where environment=${environment} and transaction_id=${transactionID} and user_id=${owner}`;
  return {
    kind: "credited" as const,
    revision: result.revision,
    payload: credited,
  };
};
