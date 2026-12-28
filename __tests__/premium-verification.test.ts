import { generateKeyPairSync } from "node:crypto";
import { CompactSign, importJWK } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ syncDevice: vi.fn(), incrementDeviceSearch: vi.fn() }));
const llm = vi.hoisted(() => ({ invokeLLM: vi.fn() }));
vi.mock("../server/db", () => db);
vi.mock("../server/_core/llm", () => llm);

import chain from "./fixtures/apple-test-chain.json";
import {
  resetPremiumVerification,
  verifyAppleProof,
  verifyGoogleProof,
  verifyPremiumProof,
} from "../server/premium-verification";
import { PHOTO_DAILY_LIMITS, resetPhotoQuotas } from "../server/photo-access";
import { appRouter } from "../server/routers";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const transaction = {
  bundleId: "siteswebs.phytocheck.app.t20260219",
  productId: "phytocheck.premium.an",
  originalTransactionId: "1000",
  signedDate: NOW + 1000,
  expiresDate: NOW + 30 * DAY,
};

async function sign(overrides: object = {}, x5c = chain.x5c) {
  return new CompactSign(new TextEncoder().encode(JSON.stringify({ ...transaction, ...overrides })))
    .setProtectedHeader({ alg: "ES256", x5c })
    .sign(await importJWK(chain.leafKeyJwk, "ES256"));
}
const checkApple = async (token: string) => verifyAppleProof(token, NOW, chain.rootFingerprint);

let google: { status: number; body: object };
const fetchMock = vi.fn(async (url: string | URL | Request) =>
  String(url).includes("oauth2")
    ? Response.json({ access_token: "acces", expires_in: 3600 })
    : Response.json(google.body, { status: google.status }),
);
const googleSubscription = (state: string, expiry = NOW + 30 * DAY, productId = "phytocheck_premium") => ({
  status: 200,
  body: { subscriptionState: state, lineItems: [{ productId, expiryTime: new Date(expiry).toISOString() }] },
});
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const android = { platform: "android" as const, token: "jeton" };
const photo = { imageUrl: "data:image/jpeg;base64,AAAA" };

function caller(ip = "1.1.1.1") {
  return appRouter.createCaller({ user: null, req: { headers: { "cf-connecting-ip": ip } }, res: {} } as any);
}

beforeEach(() => {
  resetPremiumVerification();
  resetPhotoQuotas();
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("PREMIUM_VERIFICATION", "enforce");
  vi.stubEnv(
    "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    JSON.stringify({ client_email: "test@example.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }),
  );
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  google = googleSubscription("SUBSCRIPTION_STATE_ACTIVE");
  db.syncDevice.mockImplementation(async (_id: string, isPremium: boolean) => ({ searchCount: 3, isPremium }));
  llm.invokeLLM.mockResolvedValue({ choices: [{ message: { content: "{}" } }] });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reçu Apple", () => {
  it("accepte une transaction signée et en cours", async () => {
    expect(await checkApple(await sign())).toMatchObject({ status: "active" });
  });

  it.each([
    ["apple_expired", { expiresDate: NOW - 17 * DAY }],
    ["apple_expired", { expiresDate: undefined }],
    ["apple_refunded", { revocationDate: NOW - DAY }],
    ["apple_bundle", { bundleId: "autre.application" }],
    ["apple_product", { productId: "autre.produit" }],
    ["apple_certificate_dates", { signedDate: undefined }],
  ])("refuse : %s", async (reason, overrides) => {
    expect(await checkApple(await sign(overrides))).toEqual({ status: "inactive", reason });
  });

  it("laisse le délai de paiement accordé par Apple", async () => {
    expect((await checkApple(await sign({ expiresDate: NOW - 2 * DAY }))).status).toBe("active");
  });

  it("refuse un contenu modifié, un certificat étranger et une racine non Apple", async () => {
    const [header, , signature] = (await sign()).split(".");
    const forged = Buffer.from(JSON.stringify({ ...transaction, expiresDate: NOW + 900 * DAY })).toString("base64url");
    expect(await checkApple(`${header}.${forged}.${signature}`)).toEqual({ status: "inactive", reason: "apple_signature" });
    expect(await checkApple("n'importe quoi")).toEqual({ status: "inactive", reason: "apple_signature" });
    const otherLeaf = [chain.leafWithoutAppleExtension, ...chain.x5c.slice(1)];
    expect(await checkApple(await sign({}, otherLeaf))).toEqual({ status: "inactive", reason: "apple_certificate" });
    // Empreinte Apple réelle : la chaîne de test doit être rejetée.
    expect(await verifyAppleProof(await sign(), NOW)).toEqual({ status: "inactive", reason: "apple_certificate" });
  });
});

describe("abonnement Google Play", () => {
  it.each(["ACTIVE", "IN_GRACE_PERIOD", "CANCELED"])("accepte %s avant l’échéance", async (state) => {
    google = googleSubscription(`SUBSCRIPTION_STATE_${state}`);
    expect((await verifyGoogleProof("jeton")).status).toBe("active");
  });

  it.each(["EXPIRED", "ON_HOLD", "PAUSED", "PENDING"])("refuse %s", async (state) => {
    google = googleSubscription(`SUBSCRIPTION_STATE_${state}`);
    expect((await verifyGoogleProof("jeton")).status).toBe("inactive");
  });

  it("refuse une période terminée, un autre produit et un jeton inconnu", async () => {
    google = googleSubscription("SUBSCRIPTION_STATE_CANCELED", NOW - DAY);
    expect((await verifyGoogleProof("jeton")).status).toBe("inactive");
    google = googleSubscription("SUBSCRIPTION_STATE_ACTIVE", NOW + DAY, "autre");
    expect((await verifyGoogleProof("jeton")).status).toBe("inactive");
    google = { status: 404, body: {} };
    expect(await verifyGoogleProof("jeton")).toEqual({ status: "inactive", reason: "google_404" });
  });

  it("ne conclut rien si Google ou la configuration est en défaut", async () => {
    for (const status of [401, 403, 500]) {
      google = { status, body: {} };
      expect((await verifyGoogleProof("jeton")).status).toBe("unavailable");
    }
    vi.stubEnv("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", "{ secret mal copié");
    resetPremiumVerification();
    expect(await verifyGoogleProof("jeton")).toEqual({ status: "unavailable", reason: "google_error" });
    vi.stubEnv("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", "");
    expect((await verifyGoogleProof("jeton")).status).toBe("unavailable");
  });

  it("n’interroge pas Google à chaque photo et ne journalise jamais le jeton", async () => {
    await verifyPremiumProof(android);
    await verifyPremiumProof(android);
    expect(fetchMock).toHaveBeenCalledTimes(2); // Accès OAuth, puis abonnement.
    google = { status: 404, body: {} };
    await verifyPremiumProof({ ...android, token: "jeton-secret" });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("jeton-secret");
    expect(vi.mocked(console.log).mock.calls).toEqual([[expect.stringMatching(/^\[Premium\] android active jusqu'au \d{4}-/)]]);
  });
});

describe("routes du serveur", () => {
  const sync = (proof?: typeof android) => caller().device.sync({ deviceId: "a", isPremium: true, proof });

  it("n’enregistre Premium que sur preuve lorsque le contrôle est actif", async () => {
    expect(await sync(android)).toMatchObject({ isPremium: true, revoked: false });
    expect(await sync()).toMatchObject({ isPremium: false, revoked: false });
    google = { status: 404, body: {} };
    expect(await sync({ ...android, token: "faux" })).toMatchObject({ isPremium: false, revoked: true });
  });

  it("ne retire jamais Premium sur une simple panne", async () => {
    google = { status: 500, body: {} };
    expect(await sync(android)).toMatchObject({ isPremium: true, revoked: false });
  });

  it("en observation, laisse fonctionner les anciennes versions", async () => {
    vi.stubEnv("PREMIUM_VERIFICATION", "");
    expect(await sync()).toMatchObject({ isPremium: true, revoked: false });
    google = { status: 404, body: {} };
    expect(await sync(android)).toMatchObject({ isPremium: true, revoked: false });
  });

  it("ne lève plus la limite de recherche sur simple déclaration", async () => {
    db.incrementDeviceSearch.mockResolvedValue({ allowed: false, searchCount: 50 });
    expect(await caller().device.incrementSearch({ deviceId: "a", isPremium: true })).toEqual({ allowed: false, searchCount: 50 });
  });

  it("refuse l’analyse de photo sans abonnement, avant tout coût", async () => {
    expect(await caller().analyzeLabel(photo)).toMatchObject({ success: false, error: "premium_required" });
    expect(await caller().analyzeInventoryPhoto(photo)).toMatchObject({ success: false, error: "premium_required" });
    expect(llm.invokeLLM).not.toHaveBeenCalled();
  });

  it("plafonne les analyses non vérifiées par adresse, sans bloquer un abonné", async () => {
    vi.stubEnv("PREMIUM_VERIFICATION", "");
    const { checkPhotoAccess } = await import("../server/photo-access");
    const from = (ip: string) => ({ headers: { "cf-connecting-ip": ip } });
    for (let index = 0; index < PHOTO_DAILY_LIMITS.address; index += 1) {
      expect(await checkPhotoAccess(from("2.2.2.2"))).toBeNull();
    }
    expect(await checkPhotoAccess(from("2.2.2.2"))).toBe("quota_exceeded");
    expect(await checkPhotoAccess(from("3.3.3.3"))).toBeNull();
    expect(await checkPhotoAccess(from("2.2.2.2"), android)).toBeNull();
  });
});
