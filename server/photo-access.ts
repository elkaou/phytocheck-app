import type { IncomingHttpHeaders } from "node:http";
import { PHOTO_PREMIUM_REQUIRED, PHOTO_QUOTA_EXCEEDED, type PremiumProof } from "../shared/premium";
import { decidePremium } from "./premium-verification";

/** Analyses par jour. Chaque analyse a un coût : ces plafonds bornent un abus. */
export const PHOTO_DAILY_LIMITS = {
  subscription: 200,
  // Large, car plusieurs abonnés mobiles peuvent partager la même adresse IP.
  address: 100,
  allUnverified: 1000,
} as const;

let day = "";
const counts = new Map<string, number>();

function consume(entries: [key: string, limit: number][]): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    counts.clear();
  }
  if (entries.some(([key, limit]) => (counts.get(key) ?? 0) >= limit)) return false;
  for (const [key] of entries) counts.set(key, (counts.get(key) ?? 0) + 1);
  return true;
}

export interface AddressedRequest {
  headers: IncomingHttpHeaders;
  socket?: { remoteAddress?: string };
}

/** Render est derrière Cloudflare, qui fixe cet en-tête et écrase celui du client. */
export function clientAddress(req: AddressedRequest): string {
  const header = req.headers["cf-connecting-ip"];
  return (typeof header === "string" && header) || req.socket?.remoteAddress || "unknown";
}

/** Retourne un code de refus, ou null si l'analyse est permise. */
export async function checkPhotoAccess(req: AddressedRequest, proof?: PremiumProof): Promise<string | null> {
  const decision = await decidePremium(true, proof);
  if (!decision.isPremium) return PHOTO_PREMIUM_REQUIRED;
  const allowed = decision.subscriptionKey
    ? consume([[`subscription:${decision.subscriptionKey}`, PHOTO_DAILY_LIMITS.subscription]])
    : consume([
        [`address:${clientAddress(req)}`, PHOTO_DAILY_LIMITS.address],
        ["unverified", PHOTO_DAILY_LIMITS.allUnverified],
      ]);
  if (!allowed) console.warn(`[Photo] quota atteint verified=${Boolean(decision.subscriptionKey)}`);
  return allowed ? null : PHOTO_QUOTA_EXCEEDED;
}

/** Réservé aux tests. */
export function resetPhotoQuotas(): void {
  counts.clear();
}
