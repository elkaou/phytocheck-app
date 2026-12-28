import { createHash, X509Certificate } from "node:crypto";
import { compactVerify, decodeProtectedHeader, importPKCS8, SignJWT } from "jose";
import type { PremiumProof } from "../shared/premium";

/** Identifiants publics de l'application (voir app.config.ts et lib/iap-service.ts). */
const APP_ID = "siteswebs.phytocheck.app.t20260219";
const GOOGLE_PRODUCT_ID = "phytocheck_premium";
const APPLE_PRODUCT_IDS = ["phytocheck.premium.mois", "phytocheck.premium.an"];

/** Empreinte SHA-256 publique du certificat « Apple Root CA - G3 ». */
const APPLE_ROOT_FINGERPRINT =
  "63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79";
// Extensions Apple 1.2.840.113635.100.6.11.1 et .6.2.1 (DER) : réservent la
// chaîne aux reçus App Store, et non à n'importe quel certificat émis par Apple.
const APPLE_LEAF_OID = Buffer.from("060a2a864886f76364060b01", "hex");
const APPLE_INTERMEDIATE_OID = Buffer.from("060a2a864886f76364060201", "hex");

const DAY_MS = 24 * 60 * 60 * 1000;
/** Apple garde l'accès ouvert jusqu'à 16 jours pendant un incident de paiement. */
const APPLE_GRACE_MS = 16 * DAY_MS;
const ACTIVE_CACHE_MS = 6 * 60 * 60 * 1000;
const INACTIVE_CACHE_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 5000;
const REQUEST_TIMEOUT_MS = 8000;

const GOOGLE_ENTITLED_STATES = new Set([
  "SUBSCRIPTION_STATE_ACTIVE",
  "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
  // Résilié, mais la période déjà payée reste due jusqu'à expiryTime.
  "SUBSCRIPTION_STATE_CANCELED",
]);

export type PremiumCheck =
  | { status: "active"; subscriptionKey: string; expiresAt: number }
  /** Le store ou la signature établit que la preuve ne donne pas droit à Premium. */
  | { status: "inactive"; reason: string }
  /** Impossible de conclure (configuration, réseau) : ne jamais pénaliser l'abonné. */
  | { status: "unavailable"; reason: string };

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const inactive = (reason: string): PremiumCheck => ({ status: "inactive", reason });
const unavailable = (reason: string): PremiumCheck => ({ status: "unavailable", reason });

export async function verifyAppleProof(
  token: string,
  now = Date.now(),
  rootFingerprint = APPLE_ROOT_FINGERPRINT,
): Promise<PremiumCheck> {
  let transaction: Record<string, unknown>;
  try {
    const { alg, x5c } = decodeProtectedHeader(token);
    if (alg !== "ES256" || !Array.isArray(x5c) || x5c.length !== 3) return inactive("apple_format");
    const [leaf, intermediate, root] = x5c.map((der) => new X509Certificate(Buffer.from(der, "base64")));
    if (
      root.fingerprint256 !== rootFingerprint ||
      !intermediate.ca ||
      !intermediate.checkIssued(root) ||
      !intermediate.verify(root.publicKey) ||
      !leaf.checkIssued(intermediate) ||
      !leaf.verify(intermediate.publicKey) ||
      !leaf.raw.includes(APPLE_LEAF_OID) ||
      !intermediate.raw.includes(APPLE_INTERMEDIATE_OID)
    ) {
      return inactive("apple_certificate");
    }
    const { payload } = await compactVerify(token, leaf.publicKey, { algorithms: ["ES256"] });
    transaction = JSON.parse(new TextDecoder().decode(payload));
    const signedDate = Number(transaction.signedDate);
    if (
      ![leaf, intermediate, root].every(
        (certificate) => Date.parse(certificate.validFrom) <= signedDate && signedDate <= Date.parse(certificate.validTo),
      )
    ) {
      return inactive("apple_certificate_dates");
    }
  } catch {
    return inactive("apple_signature");
  }

  if (transaction.bundleId !== APP_ID) return inactive("apple_bundle");
  if (!APPLE_PRODUCT_IDS.includes(String(transaction.productId))) return inactive("apple_product");
  if (transaction.revocationDate) return inactive("apple_refunded");
  const expiresAt = Number(transaction.expiresDate) + APPLE_GRACE_MS;
  if (!(expiresAt > now)) return inactive("apple_expired");
  return {
    status: "active",
    subscriptionKey: sha256(`ios:${String(transaction.originalTransactionId)}`),
    expiresAt,
  };
}

let googleAccessToken: { value: string; expiresAt: number } | null = null;

async function getGoogleAccessToken(credentials: string): Promise<string> {
  if (googleAccessToken && googleAccessToken.expiresAt > Date.now()) return googleAccessToken.value;
  const account = JSON.parse(credentials) as { client_email: string; private_key: string };
  const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/androidpublisher" })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(account.client_email)
    .setAudience("https://oauth2.googleapis.com/token")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(await importPKCS8(account.private_key, "RS256"));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`oauth_${response.status}`);
  const body = (await response.json()) as { access_token: string; expires_in: number };
  googleAccessToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in - 60) * 1000 };
  return googleAccessToken.value;
}

export async function verifyGoogleProof(token: string, now = Date.now()): Promise<PremiumCheck> {
  const credentials = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!credentials) return unavailable("google_not_configured");

  let subscription: {
    subscriptionState?: string;
    lineItems?: { productId?: string; expiryTime?: string }[];
  };
  try {
    const accessToken = await getGoogleAccessToken(credentials);
    const response = await fetch(
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${APP_ID}/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`,
      { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
    );
    // Jeton inventé, inconnu ou expiré depuis longtemps. Un défaut de droits
    // (401/403) vient de notre configuration et ne dit rien de l'abonné.
    if ([400, 404, 410].includes(response.status)) return inactive(`google_${response.status}`);
    if (!response.ok) return unavailable(`google_${response.status}`);
    subscription = await response.json();
  } catch (error) {
    // Ne garder que nos propres codes : une erreur brute pourrait citer la clé.
    const message = error instanceof Error ? error.message : "";
    return unavailable(/^oauth_\d+$/.test(message) ? `google_${message}` : "google_error");
  }

  const expiresAt = Math.max(
    0,
    ...(subscription.lineItems ?? [])
      .filter((item) => item.productId === GOOGLE_PRODUCT_ID)
      .map((item) => Date.parse(item.expiryTime ?? "") || 0),
  );
  if (!GOOGLE_ENTITLED_STATES.has(subscription.subscriptionState ?? "")) return inactive("google_state");
  if (expiresAt <= now) return inactive("google_expired");
  return { status: "active", subscriptionKey: sha256(`android:${token}`), expiresAt };
}

const cache = new Map<string, { check: PremiumCheck; until: number }>();

export async function verifyPremiumProof(proof: PremiumProof): Promise<PremiumCheck> {
  const key = sha256(`${proof.platform}:${proof.token}`);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.until > now) return cached.check;

  const check = proof.platform === "ios" ? await verifyAppleProof(proof.token) : await verifyGoogleProof(proof.token);
  if (check.status !== "unavailable") {
    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, {
      check,
      until: check.status === "active" ? Math.min(check.expiresAt, now + ACTIVE_CACHE_MS) : now + INACTIVE_CACHE_MS,
    });
  }
  if (check.status === "active") {
    console.log(`[Premium] ${proof.platform} active jusqu'au ${new Date(check.expiresAt).toISOString()}`);
  } else {
    console.warn(`[Premium] ${proof.platform} ${check.status} ${check.reason} enforce=${isPremiumEnforced()}`);
  }
  return check;
}

/**
 * Tant que cette variable n'est pas activée, le serveur observe et journalise
 * sans rien refuser : les versions 1.4.1 et antérieures n'envoient pas de preuve.
 */
export function isPremiumEnforced(): boolean {
  return process.env.PREMIUM_VERIFICATION === "enforce";
}

export interface PremiumDecision {
  isPremium: boolean;
  /** Vrai seulement si le store a clairement démenti l'abonnement. */
  revoked: boolean;
  subscriptionKey?: string;
}

export async function decidePremium(claimed: boolean, proof?: PremiumProof): Promise<PremiumDecision> {
  if (!claimed) return { isPremium: false, revoked: false };
  if (!proof) return { isPremium: !isPremiumEnforced(), revoked: false };
  const check = await verifyPremiumProof(proof);
  if (check.status === "active") {
    return { isPremium: true, revoked: false, subscriptionKey: check.subscriptionKey };
  }
  const revoked = check.status === "inactive" && isPremiumEnforced();
  return { isPremium: !revoked, revoked };
}

/** Réservé aux tests. */
export function resetPremiumVerification(): void {
  cache.clear();
  googleAccessToken = null;
}
