import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import bundleManifest from "@/assets/data/manifest.json";

const mocks = vi.hoisted(() => {
  const fileBase = "file:///mock/";
  const storage: Record<string, string> = {};
  const files: Record<string, string> = {};
  const payloads: Record<string, unknown> = {};
  const statuses: Record<string, number> = {};
  const setItem = vi.fn(async (key: string, value: string) => { storage[key] = value; });
  const download = vi.fn(async (url: string, destination: string) => {
    const file = new URL(url).pathname.split("/").pop()!;
    files[destination] = typeof payloads[file] === "string" ? payloads[file] as string : JSON.stringify(payloads[file]);
    return { uri: destination, status: statuses[file] ?? 200 };
  });
  return { fileBase, storage, files, payloads, statuses, setItem, download };
});
const { fileBase: FILE_BASE, storage, files, payloads, statuses, setItem, download } = mocks;
const VERSION = "@phytocheck/remote_version";
const POINTER = "@phytocheck/active_ephy_snapshot";
const LAST = "@phytocheck/last_remote_update";
const LEGACY_PRODUCTS = `${FILE_BASE}phytocheck_products.json`;
const LEGACY_RISKS = `${FILE_BASE}phytocheck_risk_phrases.json`;
const LEGACY_USAGES = `${FILE_BASE}phytocheck_usages.json`;

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => mocks.storage[key] ?? null),
    setItem: mocks.setItem,
    removeItem: vi.fn(async (key: string) => { delete mocks.storage[key]; }),
  },
}));
vi.mock("expo-file-system/legacy", () => ({
  documentDirectory: mocks.fileBase,
  EncodingType: { UTF8: "utf8" },
  getInfoAsync: vi.fn(async (path: string) => ({
    exists: path in mocks.files,
    md5: path in mocks.files ? createHash("md5").update(mocks.files[path]).digest("hex") : undefined,
  })),
  readAsStringAsync: vi.fn(async (path: string) => mocks.files[path] ?? ""),
  writeAsStringAsync: vi.fn(async (path: string, content: string) => { mocks.files[path] = content; }),
  makeDirectoryAsync: vi.fn(async () => undefined),
  downloadAsync: mocks.download,
  moveAsync: vi.fn(async ({ from, to }: { from: string; to: string }) => {
    mocks.files[to] = mocks.files[from]; delete mocks.files[from];
  }),
  deleteAsync: vi.fn(async (path: string) => {
    Object.keys(mocks.files).filter((key) => key === path || key.startsWith(path)).forEach((key) => delete mocks.files[key]);
  }),
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
const mockFetch = vi.fn();
global.fetch = mockFetch;

import { checkAndUpdateInBackground, clearDataCache, loadCachedData, type DataManifest } from "@/lib/data-update-service";

const legacyManifest = (): DataManifest => ({ version: "1.0", updated_at: "08/04/2026", products_count: 1, risks_count: 1, usages_count: 1 });
function schemaManifest(revision = "revision-one"): DataManifest {
  return {
    ...legacyManifest(), schema_version: 2, dataset_revision: revision,
    content_hashes: Object.fromEntries(Object.entries(payloads).filter(([file]) => file !== "emergency-authorizations.json").map(([file, value]) =>
      [file, `md5:${createHash("md5").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex")}`])),
  };
}
function remote(manifest: DataManifest) {
  mockFetch.mockResolvedValue({ ok: true, json: async () => manifest });
}
async function update(bundleDate = "25/03/2026"): Promise<boolean> {
  let updated = false;
  checkAndUpdateInBackground(() => { updated = true; }, bundleDate);
  await new Promise((resolve) => setTimeout(resolve, 80));
  return updated;
}
function legacyCache() {
  storage[VERSION] = "08/04/2026";
  files[LEGACY_PRODUCTS] = JSON.stringify([{ amm: "123" }]);
  files[LEGACY_RISKS] = JSON.stringify({ "123": [{ code: "H300" }] });
  files[LEGACY_USAGES] = JSON.stringify({ "123": [{ culture: "Blé", etat: "Retrait" }] });
}

describe("data-update-service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setItem.mockImplementation(async (key, value) => { storage[key] = value; });
    for (const record of [storage, files, payloads, statuses]) Object.keys(record).forEach((key) => delete record[key]);
    payloads["products.json"] = [{ amm: "123" }];
    payloads["risk-phrases.json"] = { "123": [{ code: "H300" }] };
    payloads["usages.json"] = { "123": [{ culture: "Blé", usage: "Blé*Désherbage", usage_key: "123:line-a", etat: "Retrait", regulatory_dates_known: true, date_fin_utilisation: "2026-12-10" }] };
    payloads["emergency-authorizations.json"] = [];
    mockFetch.mockReset();
  });

  it("ajoute un cache-buster et active les trois fichiers dans un seul dossier", async () => {
    remote(schemaManifest());
    expect(await update()).toBe(true);
    expect(mockFetch.mock.calls[0][0]).toContain("manifest.json?_cb=");
    expect(download.mock.calls).toHaveLength(3);
    expect(download.mock.calls.every(([url]) => url.includes("_cb="))).toBe(true);
    const pointer = JSON.parse(storage[POINTER]);
    expect(download.mock.calls.every(([, path]) => path.startsWith(pointer.directory))).toBe(true);
    expect(files[pointer.directory + "manifest.json"]).toBeDefined();
    expect(files[LEGACY_PRODUCTS]).toBeUndefined();
    expect((await loadCachedData())?.updatedAt).toBe("08/04/2026");
  });

  it("détecte une révision modifiée à date et volumes identiques", async () => {
    remote(schemaManifest("one")); expect(await update()).toBe(true);
    const oldPointer = storage[POINTER]; delete storage[LAST];
    payloads["usages.json"] = { "123": [{ ...(payloads["usages.json"] as any)["123"][0], date_fin_utilisation: "2027-04-30" }] };
    remote(schemaManifest("two")); expect(await update()).toBe(true);
    expect(storage[POINTER]).not.toBe(oldPointer);
    expect((await loadCachedData())?.usages["123"][0]).toMatchObject({ date_fin_utilisation: "2027-04-30" });
  });

  it("retélécharge un ancien cache à date identique quand le schéma augmente", async () => {
    legacyCache(); remote(schemaManifest());
    expect(await update()).toBe(true);
    expect(storage[POINTER]).toBeDefined();
  });

  it("ne retélécharge pas un snapshot validé à révision identique", async () => {
    const manifest = schemaManifest(); remote(manifest); expect(await update()).toBe(true);
    delete storage[LAST]; download.mockClear();
    expect(await update()).toBe(false); expect(download).not.toHaveBeenCalled();
  });

  it("ne retélécharge pas le bundle complet à révision identique", async () => {
    remote(bundleManifest); expect(await update(bundleManifest.updated_at)).toBe(false);
    expect(download).not.toHaveBeenCalled();
  });

  it("valide le snapshot embarqué réel, mélanges et lignes incohérentes marquées inconnues inclus", async () => {
    for (const file of ["products.json", "risk-phrases.json", "usages.json"]) payloads[file] = readFileSync(`assets/data/${file}`, "utf8");
    remote(bundleManifest); expect(await update("01/01/2000")).toBe(true);
    const result = await loadCachedData();
    expect(result?.products.length).toBe(bundleManifest.products_count);
    expect(result?.usages["2160016"]).toHaveLength(2);
    expect(result?.usages["2190686/2161101"]).toBeDefined();
  });

  it.each(["products.json", "risk-phrases.json", "usages.json"])("garde tout l’ancien cache si %s échoue", async (file) => {
    legacyCache(); const before = { ...files }; statuses[file] = 503;
    remote(schemaManifest()); expect(await update("01/04/2026")).toBe(false);
    expect(files).toEqual(before); expect(storage[POINTER]).toBeUndefined();
    expect(storage[VERSION]).toBe("08/04/2026"); expect(storage[LAST]).toBeUndefined();
  });

  it("garde le pointeur actif et les données si un téléchargement ultérieur échoue", async () => {
    remote(schemaManifest("one")); expect(await update()).toBe(true);
    const pointer = storage[POINTER]; const previous = await loadCachedData(); delete storage[LAST];
    statuses["usages.json"] = 404; remote(schemaManifest("two"));
    expect(await update()).toBe(false); expect(storage[POINTER]).toBe(pointer);
    expect(await loadCachedData()).toEqual(previous);
  });

  it("ne publie rien si l’écriture du pointeur échoue", async () => {
    legacyCache(); setItem.mockImplementation(async (key, value) => {
      if (key === POINTER) throw new Error("disk unavailable"); storage[key] = value;
    });
    remote(schemaManifest()); expect(await update()).toBe(false);
    expect(storage[VERSION]).toBe("08/04/2026"); expect(storage[POINTER]).toBeUndefined();
    expect(Object.keys(files).filter((path) => path.includes("revisions"))).toEqual([]);
  });

  it.each(["not-json", [], { "123": [{ culture: "Blé", usage: "x", usage_key: "one", regulatory_dates_known: true, date_fin_utilisation: "2026-02-30" }] }])("refuse un usages.json invalide : %j", async (bad) => {
    legacyCache(); payloads["usages.json"] = bad; remote(schemaManifest());
    expect(await update()).toBe(false); expect(storage[POINTER]).toBeUndefined();
    expect(storage[VERSION]).toBe("08/04/2026");
  });

  it("refuse les empreintes divergentes même si le JSON est valide", async () => {
    const manifest = schemaManifest(); manifest.content_hashes!["usages.json"] = "md5:" + "0".repeat(32);
    remote(manifest); expect(await update()).toBe(false); expect(storage[POINTER]).toBeUndefined();
  });

  it("préserve deux DAR distincts et refuse des clés dupliquées", async () => {
    const base = (payloads["usages.json"] as any)["123"][0];
    payloads["usages.json"] = { "123": [{ ...base, dar_bbch: "69" }, { ...base, dar: "28", usage_key: "123:line-b" }] };
    const manifest = schemaManifest(); manifest.usages_count = 2;
    remote(manifest); expect(await update()).toBe(true);
    expect((await loadCachedData())?.usages["123"]).toHaveLength(2);
    delete storage[LAST];
    payloads["usages.json"] = { "123": [{ ...base, dar_bbch: "69" }, { ...base, dar: "28" }] };
    const bad = schemaManifest("changed"); bad.usages_count = 2; remote(bad);
    expect(await update()).toBe(false);
  });

  it("tolère un ancien cache sans prétendre connaître les dates", async () => {
    legacyCache(); const result = await loadCachedData();
    expect(result?.usages["123"][0]).toEqual({ culture: "Blé", etat: "Retrait" });
    delete files[LEGACY_USAGES]; expect((await loadCachedData())?.usages).toEqual({});
  });

  it("ne fabrique pas de snapshot à partir d’un pointeur corrompu", async () => {
    legacyCache(); storage[POINTER] = "broken"; expect(await loadCachedData()).toBeNull();
  });

  it("ne bloque pas une nouvelle tentative Ephy après succès Article 53 et échec usages", async () => {
    legacyCache(); statuses["usages.json"] = 500;
    const manifest = schemaManifest(); manifest.emergency_authorizations = { updated_at: "2026-10-02T11:49:03Z", count: 0 };
    remote(manifest); expect(await update()).toBe(true);
    expect(storage[VERSION]).toBe("08/04/2026"); expect(storage[LAST]).toBeUndefined();
    expect(storage["@phytocheck/emergency_authorizations_version"]).toBe("2026-10-02T11:49:03Z");
  });

  it("supprime aussi le dossier de révisions et son pointeur", async () => {
    remote(schemaManifest()); expect(await update()).toBe(true); await clearDataCache();
    expect(storage[POINTER]).toBeUndefined(); expect(storage[VERSION]).toBeUndefined(); expect(files).toEqual({});
  });
});
