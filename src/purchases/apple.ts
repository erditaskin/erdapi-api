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
export function purchaseEnvironmentForOrigin(apiURL: string) {
  switch (apiURL) {
    case "https://api.erdapi.com":
      return Environment.PRODUCTION;
    case "https://api-test.erdapi.com":
      return Environment.SANDBOX;
    default:
      return null;
  }
}

const masterlandCatalog = new Map(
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
  bundleId: z.string(),
  quantity: z.literal(1),
  type: z.literal(Type.CONSUMABLE),
  purchaseDate: z.number().int().min(1).max(8_640_000_000_000_000),
  revocationDate: z.undefined().optional(),
});

export const validatePurchase = (
  payload: unknown,
  owner: string,
  environment: z.infer<typeof purchaseEnvironment>,
  bundleId = "com.erditaskin.masterland",
  catalog: ReadonlyMap<string, number> = masterlandCatalog,
) => {
  const parsed = transaction.safeParse(payload);
  if (!parsed.success || parsed.data.bundleId !== bundleId) throw new ApiError("validation");
  const purchase = parsed.data;
  if (
    purchase.environment !== environment || purchase.bundleId !== bundleId ||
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
  bundleId = "com.erditaskin.masterland",
  appStoreId = 6835346739,
) => {
  const root = await readFile(rootPath);
  return new SignedDataVerifier(
    [root],
    true,
    environment,
    bundleId,
    appStoreId,
  );
};
