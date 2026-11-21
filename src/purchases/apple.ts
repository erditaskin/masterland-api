import {
  Environment,
  SignedDataVerifier,
  Type,
} from "@apple/app-store-server-library";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ApiError } from "../core.js";

export const purchaseEnvironment = z.enum([
  Environment.SANDBOX,
  Environment.PRODUCTION,
]);
const catalog = new Map(
  [100, 250, 600, 1500].map((gems) => [
    `com.erditaskin.masterland.gems${gems}`,
    gems,
  ]),
);
const transaction = z.object({
  transactionId: z.string().regex(/^\d{1,32}$/),
  productId: z.string(),
  appAccountToken: z.uuid(),
  environment: purchaseEnvironment,
  bundleId: z.literal("com.erditaskin.masterland"),
  quantity: z.literal(1),
  type: z.literal(Type.CONSUMABLE),
  purchaseDate: z.number().int().min(1).max(8_640_000_000_000_000),
  revocationDate: z.undefined().optional(),
});

export const validatePurchase = (
  payload: unknown,
  owner: string,
  environment: z.infer<typeof purchaseEnvironment>,
) => {
  const parsed = transaction.safeParse(payload);
  if (!parsed.success) throw new ApiError("validation");
  const purchase = parsed.data;
  if (
    purchase.environment !== environment ||
    purchase.appAccountToken.toLowerCase() !== owner.toLowerCase()
  )
    throw new ApiError("forbidden");
  const gems = catalog.get(purchase.productId);
  if (!gems) throw new ApiError("validation");
  return { ...purchase, gems };
};

export const loadPurchaseVerifier = async (
  rootPath: string,
  environment: z.infer<typeof purchaseEnvironment>,
) => {
  const root = await readFile(rootPath);
  return new SignedDataVerifier(
    [root],
    true,
    environment,
    "com.erditaskin.masterland",
    6835346739,
  );
};
