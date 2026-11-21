import assert from "node:assert/strict";
import { test } from "node:test";
import { Environment, Type } from "@apple/app-store-server-library";
import { validatePurchase } from "../src/purchases/apple.js";

const owner = "dfe84583-7214-4b91-bdc3-b3f7f9167cf5";
const sandbox = {
  transactionId: "24000012345",
  productId: "com.erditaskin.masterland.gems250",
  appAccountToken: owner,
  environment: Environment.SANDBOX,
  bundleId: "com.erditaskin.masterland",
  quantity: 1,
  type: Type.CONSUMABLE,
  purchaseDate: 1795246200000,
};

test("verified Apple payload maps product to the server catalog amount", () => {
  assert.equal(validatePurchase(sandbox, owner, Environment.SANDBOX).gems, 250);
});

test("purchase payload rejects wrong owner, environment, quantity, app and revoked transactions", () => {
  assert.throws(
    () =>
      validatePurchase(
        sandbox,
        "58e61bfb-9c78-45bc-8921-bc61b4baff7b",
        Environment.SANDBOX,
      ),
    /forbidden/,
  );
  assert.throws(
    () => validatePurchase(sandbox, owner, Environment.PRODUCTION),
    /forbidden/,
  );
  for (const override of [
    { quantity: 2 },
    { productId: "unknown" },
    { bundleId: "another.app" },
    { revocationDate: sandbox.purchaseDate + 1 },
    { type: Type.NON_CONSUMABLE },
    { appAccountToken: undefined },
  ])
    assert.throws(
      () =>
        validatePurchase(
          { ...sandbox, ...override },
          owner,
          Environment.SANDBOX,
        ),
      /validation/,
    );
});
