import { z } from "zod";

/**
 * Preuve d'achat remise par le store : jeton d'achat Google Play, ou
 * transaction StoreKit 2 signée par Apple (JWS). Ne jamais la journaliser.
 */
export const premiumProofSchema = z.object({
  platform: z.enum(["ios", "android"]),
  token: z.string().min(1).max(20_000),
});

export type PremiumProof = z.infer<typeof premiumProofSchema>;

export const PHOTO_PREMIUM_REQUIRED = "premium_required";
export const PHOTO_QUOTA_EXCEEDED = "quota_exceeded";
