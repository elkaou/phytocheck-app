import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { Platform } from "react-native";

import type { EmergencyAuthorization } from "./emergency-authorizations";
import bundleManifest from "@/assets/data/manifest.json";

// URL de base GitHub Pages — source de vérité pour les données réglementaires.
const GITHUB_PAGES_BASE = "https://elkaou.github.io/phytocheck-data";

// Clés AsyncStorage (métadonnées légères uniquement)
const CACHE_KEYS = {
  LAST_UPDATE: "@phytocheck/last_remote_update",
  REMOTE_VERSION: "@phytocheck/remote_version",
  EMERGENCY_VERSION: "@phytocheck/emergency_authorizations_version",
  ACTIVE_SNAPSHOT: "@phytocheck/active_ephy_snapshot",
};

// Chemins fichiers locaux (FileSystem — pour les gros fichiers JSON)
const FILE_PATHS = {
  PRODUCTS: (FileSystem.documentDirectory ?? "") + "phytocheck_products.json",
  RISK_PHRASES: (FileSystem.documentDirectory ?? "") + "phytocheck_risk_phrases.json",
  USAGES: (FileSystem.documentDirectory ?? "") + "phytocheck_usages.json",
  EMERGENCY_AUTHORIZATIONS: (FileSystem.documentDirectory ?? "") + "phytocheck_emergency_authorizations.json",
};
const SNAPSHOTS_ROOT = (FileSystem.documentDirectory ?? "") + "phytocheck_revisions/";
const DATA_FILES = ["products.json", "risk-phrases.json", "usages.json"] as const;

// Intervalle minimum entre deux vérifications (1 h en ms)
const CHECK_INTERVAL_MS = 1 * 60 * 60 * 1000;

export interface EmergencyAuthorizationsManifest {
  updated_at: string;
  count: number;
  active_source_count?: number;
  source_url?: string;
}

export interface DataManifest {
  version: string;
  updated_at: string;
  products_count: number;
  risks_count: number;
  usages_count?: number;
  schema_version?: number;
  dataset_revision?: string;
  content_hashes?: Record<string, string>;
  emergency_authorizations?: EmergencyAuthorizationsManifest;
}

interface ActiveSnapshot {
  directory: string;
  manifest: DataManifest;
}

interface UpdatePlan {
  manifest: DataManifest;
  updateEphy: boolean;
  updateEmergencyAuthorizations: boolean;
}

/** Ajoute un paramètre cache-buster à une URL pour contourner le cache CDN. */
function cacheBust(url: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}_cb=${Date.now()}`;
}

/** Parse une date JJ/MM/AAAA ou un horodatage ISO vers un timestamp comparable. */
function parseVersionTimestamp(value: string | undefined): number {
  if (!value) return 0;
  const parts = value.split("/");
  if (parts.length === 3) {
    const [day, month, year] = parts;
    const date = new Date(Number(year), Number(month) - 1, Number(day));
    return Number.isNaN(date.getTime()) ? 0 : date.getTime();
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Lit un fichier JSON depuis le système de fichiers local. */
async function readLocalFile(path: string): Promise<unknown | null> {
  try {
    if (Platform.OS === "web") return null;
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return null;
    const content = await FileSystem.readAsStringAsync(path, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    return JSON.parse(content);
  } catch (error) {
    console.log("[DataUpdate] Error reading local file:", path, error);
    return null;
  }
}

function emergencyManifestIsValid(manifest: DataManifest): boolean {
  const emergency = manifest.emergency_authorizations;
  return Boolean(
    emergency &&
      typeof emergency.updated_at === "string" &&
      typeof emergency.count === "number",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function manifestIsValid(value: unknown): value is DataManifest {
  if (!isRecord(value) || typeof value.updated_at !== "string" || !parseVersionTimestamp(value.updated_at)) return false;
  for (const field of ["products_count", "risks_count", "usages_count"]) {
    if (field === "usages_count" && value[field] === undefined) continue;
    if (!Number.isInteger(value[field]) || (value[field] as number) < 0) return false;
  }
  if (value.schema_version !== undefined && (!Number.isInteger(value.schema_version) || (value.schema_version as number) < 1 || (value.schema_version as number) > 2)) return false;
  if (value.dataset_revision !== undefined && (typeof value.dataset_revision !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(value.dataset_revision))) return false;
  if ((value.schema_version as number) >= 2) {
    if (!value.dataset_revision || !isRecord(value.content_hashes) || value.usages_count === undefined) return false;
    const hashes = value.content_hashes;
    if (DATA_FILES.some((file) => typeof hashes[file] !== "string" || !/^md5:[a-f0-9]{32}$/.test(hashes[file] as string))) return false;
  }
  return true;
}

function sourceAmmIsValid(value: unknown): value is string {
  // Ephy inclut aussi des mélanges, ex. « 2190686/2161101 ».
  return typeof value === "string" && /^\d+(?:\s*[/+-]\s*\d+)*$/.test(value);
}

function strictIsoDate(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number(value.slice(0, 4)) >= 1900 && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function usagesAreValid(value: unknown, schema = 1): value is Record<string, unknown[]> {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([amm, entries]) => {
    if (!sourceAmmIsValid(amm) || !Array.isArray(entries)) return false;
    const keys = new Set<string>();
    return entries.every((entry) => {
      if (!isRecord(entry) || typeof entry.culture !== "string" || !entry.culture.trim()) return false;
      if (entry.usage_id !== undefined && (typeof entry.usage_id !== "string" || !/^\d+$/.test(entry.usage_id))) return false;
      if (schema >= 2) {
        if (typeof entry.regulatory_dates_known !== "boolean" || typeof entry.usage !== "string" || !entry.usage || typeof entry.usage_key !== "string" || !entry.usage_key || keys.has(entry.usage_key)) return false;
        keys.add(entry.usage_key);
      }
      for (const field of ["date_decision", "date_retrait_usage", "date_fin_distribution", "date_fin_utilisation"]) {
        if (entry[field] != null && !strictIsoDate(entry[field])) return false;
      }
      const withdrawal = entry.date_retrait_usage as string | undefined;
      const distribution = entry.date_fin_distribution as string | undefined;
      const useEnd = entry.date_fin_utilisation as string | undefined;
      const inconsistent = (withdrawal && distribution && distribution < withdrawal) ||
        (withdrawal && useEnd && useEnd < withdrawal) || (distribution && useEnd && distribution > useEnd);
      return !inconsistent || entry.regulatory_dates_known === false;
    });
  });
}

function snapshotDataIsValid(products: unknown, risks: unknown, usages: unknown, manifest?: DataManifest): boolean {
  if (!Array.isArray(products) || !products.length || !products.every((product) => isRecord(product) && sourceAmmIsValid(product.amm))) return false;
  if (!isRecord(risks) || !Object.values(risks).every((entries) => Array.isArray(entries) && entries.every((entry) => isRecord(entry) && typeof entry.code === "string"))) return false;
  if (!usagesAreValid(usages, manifest?.schema_version)) return false;
  if (manifest) {
    if (products.length !== manifest.products_count || Object.keys(risks).length !== manifest.risks_count) return false;
    if (manifest.usages_count !== undefined && Object.values(usages as Record<string, unknown[]>).reduce((count, entries) => count + entries.length, 0) !== manifest.usages_count) return false;
  }
  return true;
}

async function readActiveSnapshot(): Promise<ActiveSnapshot | null> {
  const raw = await AsyncStorage.getItem(CACHE_KEYS.ACTIVE_SNAPSHOT);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (!isRecord(value) || typeof value.directory !== "string" || !value.directory.startsWith(SNAPSHOTS_ROOT) || value.directory.includes("..") || !manifestIsValid(value.manifest)) return null;
    return value as unknown as ActiveSnapshot;
  } catch { return null; }
}

async function ephyNeedsUpdate(manifest: DataManifest, bundleDate?: string): Promise<boolean> {
  const snapshot = await readActiveSnapshot();
  const cachedVersion = await AsyncStorage.getItem(CACHE_KEYS.REMOTE_VERSION);
  const remoteTimestamp = parseVersionTimestamp(manifest.updated_at);
  const referenceVersion = snapshot?.manifest.updated_at ?? cachedVersion ?? bundleDate ?? bundleManifest.updated_at;
  const referenceTimestamp = parseVersionTimestamp(referenceVersion);

  if (remoteTimestamp > referenceTimestamp) return true;
  if (remoteTimestamp < referenceTimestamp) return false;
  const referenceManifest = snapshot?.manifest ?? (!cachedVersion ? bundleManifest as DataManifest : undefined);
  if ((manifest.schema_version ?? 1) > (referenceManifest?.schema_version ?? 1)) return true;
  if (manifest.dataset_revision && manifest.dataset_revision !== referenceManifest?.dataset_revision) return true;
  if (snapshot) {
    const data = await Promise.all(DATA_FILES.map((file) => readLocalFile(snapshot.directory + file)));
    return !snapshotDataIsValid(data[0], data[1], data[2], snapshot.manifest);
  }
  // Le bundle est déjà un instantané complet : inutile de le retélécharger.
  if (!cachedVersion && manifest.dataset_revision && manifest.dataset_revision === (bundleManifest as DataManifest).dataset_revision) return false;

  // Une mise à jour peut avoir lieu le même jour : comparer le volume des produits.
  if (remoteTimestamp === referenceTimestamp && manifest.products_count !== undefined) {
    const cachedProducts = await readLocalFile(FILE_PATHS.PRODUCTS);
    if (Array.isArray(cachedProducts) && manifest.products_count !== cachedProducts.length) return true;
  }

  // Première installation après l'ajout des usages : les télécharger même avec même version.
  const usagesInfo = await FileSystem.getInfoAsync(FILE_PATHS.USAGES);
  return !usagesInfo.exists;
}

async function emergencyAuthorizationsNeedUpdate(
  manifest: DataManifest,
  bundleEmergencyDate?: string,
): Promise<boolean> {
  if (!emergencyManifestIsValid(manifest)) return false;
  const emergency = manifest.emergency_authorizations!;
  const cachedVersion = await AsyncStorage.getItem(CACHE_KEYS.EMERGENCY_VERSION);
  const remoteTimestamp = parseVersionTimestamp(emergency.updated_at);
  const referenceTimestamp = parseVersionTimestamp(cachedVersion ?? bundleEmergencyDate);

  if (remoteTimestamp > referenceTimestamp) return true;

  const cachedAuthorizations = await readLocalFile(FILE_PATHS.EMERGENCY_AUTHORIZATIONS);
  return !Array.isArray(cachedAuthorizations) || cachedAuthorizations.length !== emergency.count;
}

/** Vérifie les nouveautés E-Phy et Article 53 présentes dans le manifest distant. */
async function checkForUpdate(
  bundleDate?: string,
  bundleEmergencyDate?: string,
): Promise<UpdatePlan | null> {
  try {
    const lastCheck = await AsyncStorage.getItem(CACHE_KEYS.LAST_UPDATE);
    if (lastCheck) {
      const elapsed = Date.now() - Number(lastCheck);
      if (elapsed < CHECK_INTERVAL_MS) {
        console.log("[DataUpdate] Skipping check — last check was", Math.round(elapsed / 60000), "min ago");
        return null;
      }
    }

    const manifestUrl = cacheBust(`${GITHUB_PAGES_BASE}/manifest.json`);
    const response = await fetch(manifestUrl, {
      headers: {
        "Cache-Control": "no-cache, no-store, must-revalidate",
        Pragma: "no-cache",
      },
    });

    if (!response.ok) {
      console.log("[DataUpdate] Manifest fetch failed:", response.status);
      await AsyncStorage.setItem(CACHE_KEYS.LAST_UPDATE, Date.now().toString());
      return null;
    }

    const manifest: unknown = await response.json();
    if (!manifestIsValid(manifest)) {
      console.log("[DataUpdate] Invalid regulatory manifest");
      return null;
    }
    const [updateEphy, updateEmergencyAuthorizations] = await Promise.all([
      ephyNeedsUpdate(manifest, bundleDate),
      emergencyAuthorizationsNeedUpdate(manifest, bundleEmergencyDate),
    ]);

    console.log("[DataUpdate] Update plan:", JSON.stringify({
      updateEphy,
      updateEmergencyAuthorizations,
      ephyDate: manifest.updated_at,
      emergencyDate: manifest.emergency_authorizations?.updated_at,
    }));

    if (!updateEphy && !updateEmergencyAuthorizations) {
      await AsyncStorage.setItem(CACHE_KEYS.LAST_UPDATE, Date.now().toString());
      return null;
    }

    return { manifest, updateEphy, updateEmergencyAuthorizations };
  } catch (error) {
    console.log("[DataUpdate] Error checking for update:", error);
    return null;
  }
}

async function downloadEphyData(manifest: DataManifest): Promise<boolean> {
  const directory = `${SNAPSHOTS_ROOT}${manifest.dataset_revision ?? "legacy"}-${Date.now()}-${Math.random().toString(36).slice(2)}/`;
  let activated = false;
  try {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    // Attendre aussi les échecs : aucun téléchargement encore en cours lors
    // du nettoyage. Le pointeur actif n'est jamais modifié partiellement.
    const results = await Promise.allSettled(DATA_FILES.map((file) =>
      FileSystem.downloadAsync(cacheBust(`${GITHUB_PAGES_BASE}/${file}`), directory + file)));
    if (results.some((result) => result.status === "rejected" || result.value.status !== 200)) return false;
    const data = await Promise.all(DATA_FILES.map((file) => readLocalFile(directory + file)));
    if (!snapshotDataIsValid(data[0], data[1], data[2], manifest)) return false;
    for (const file of DATA_FILES) {
      const expected = manifest.content_hashes?.[file];
      if (!expected) continue;
      const info = await FileSystem.getInfoAsync(directory + file, { md5: true });
      if (!info.exists || !('md5' in info) || `md5:${info.md5}` !== expected) return false;
    }
    await FileSystem.writeAsStringAsync(directory + "manifest.json", JSON.stringify(manifest), { encoding: FileSystem.EncodingType.UTF8 });
    // Seule activation : une écriture atomique de la clé vers un dossier complet.
    await AsyncStorage.setItem(CACHE_KEYS.ACTIVE_SNAPSHOT, JSON.stringify({ directory, manifest }));
    activated = true;
    // Compat métadonnée ancienne ; le pointeur est désormais source de vérité.
    try { await AsyncStorage.setItem(CACHE_KEYS.REMOTE_VERSION, manifest.updated_at); } catch { /* snapshot déjà validé et activé */ }
    console.log("[DataUpdate] E-Phy snapshot activated:", manifest.dataset_revision ?? manifest.updated_at);
    return true;
  } catch (error) {
    console.log("[DataUpdate] Error downloading E-Phy data:", error);
    return false;
  } finally {
    if (!activated) await FileSystem.deleteAsync(directory, { idempotent: true }).catch(() => undefined);
  }
}

async function downloadEmergencyAuthorizations(manifest: DataManifest): Promise<boolean> {
  const emergency = manifest.emergency_authorizations;
  if (!emergencyManifestIsValid(manifest) || !emergency) return false;

  const temporaryPath = FILE_PATHS.EMERGENCY_AUTHORIZATIONS + ".tmp";
  try {
    const result = await FileSystem.downloadAsync(
      cacheBust(`${GITHUB_PAGES_BASE}/emergency-authorizations.json`),
      temporaryPath,
    );
    if (result.status !== 200) {
      console.log("[DataUpdate] Article 53 download failed:", result.status);
      return false;
    }

    const data = await readLocalFile(temporaryPath);
    if (!Array.isArray(data)) {
      console.log("[DataUpdate] Downloaded Article 53 data is invalid");
      return false;
    }

    await FileSystem.moveAsync({ from: temporaryPath, to: FILE_PATHS.EMERGENCY_AUTHORIZATIONS });
    await AsyncStorage.setItem(CACHE_KEYS.EMERGENCY_VERSION, emergency.updated_at);
    console.log("[DataUpdate] Article 53 cache updated:", data.length, "decisions");
    return true;
  } catch (error) {
    console.log("[DataUpdate] Error downloading Article 53 data:", error);
    return false;
  } finally {
    await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
  }
}

/** Télécharge uniquement les fichiers réellement modifiés dans le manifest. */
async function downloadAndCache(plan: UpdatePlan): Promise<boolean> {
  try {
    if (Platform.OS === "web") {
      console.log("[DataUpdate] Web platform — using embedded regulatory data");
      return false;
    }

    const results = await Promise.all([
      plan.updateEphy ? downloadEphyData(plan.manifest) : Promise.resolve(false),
      plan.updateEmergencyAuthorizations
        ? downloadEmergencyAuthorizations(plan.manifest)
        : Promise.resolve(false),
    ]);

    const success = results.some(Boolean);
    const allRequestedSucceeded = (!plan.updateEphy || results[0]) && (!plan.updateEmergencyAuthorizations || results[1]);
    if (allRequestedSucceeded) await AsyncStorage.setItem(CACHE_KEYS.LAST_UPDATE, Date.now().toString());
    return success;
  } catch (error) {
    console.log("[DataUpdate] Background download error:", error);
    return false;
  }
}

/** Charge les données E-Phy depuis le cache local. */
export async function loadCachedData(): Promise<{
  products: unknown[];
  riskPhrases: Record<string, unknown[]>;
  usages: Record<string, unknown[]>;
  updatedAt: string;
} | null> {
  try {
    if (Platform.OS === "web") return null;

    const snapshot = await readActiveSnapshot();
    if (snapshot) {
      const data = await Promise.all(DATA_FILES.map((file) => readLocalFile(snapshot.directory + file)));
      if (!snapshotDataIsValid(data[0], data[1], data[2], snapshot.manifest)) return null;
      return { products: data[0] as unknown[], riskPhrases: data[1] as Record<string, unknown[]>, usages: data[2] as Record<string, unknown[]>, updatedAt: snapshot.manifest.updated_at };
    }
    // Un pointeur corrompu ne doit pas reconstituer un snapshot depuis des
    // anciens fichiers d'origine indépendante.
    if (await AsyncStorage.getItem(CACHE_KEYS.ACTIVE_SNAPSHOT)) return null;
    const updatedAt = await AsyncStorage.getItem(CACHE_KEYS.REMOTE_VERSION);
    if (!updatedAt) return null;

    const [products, riskPhrases, usages] = await Promise.all([
      readLocalFile(FILE_PATHS.PRODUCTS),
      readLocalFile(FILE_PATHS.RISK_PHRASES),
      readLocalFile(FILE_PATHS.USAGES),
    ]);

    if (!Array.isArray(products) || !products.length || !isRecord(riskPhrases)) return null;
    return {
      products,
      riskPhrases: riskPhrases as Record<string, unknown[]>,
      usages: (usagesAreValid(usages) ? usages : {}) as Record<string, unknown[]>,
      updatedAt,
    };
  } catch (error) {
    console.log("[DataUpdate] Error loading E-Phy cache:", error);
    return null;
  }
}

/** Charge les décisions Article 53 depuis le cache local. */
export async function loadCachedEmergencyAuthorizations(): Promise<{
  authorizations: EmergencyAuthorization[];
  updatedAt: string;
} | null> {
  try {
    if (Platform.OS === "web") return null;
    const updatedAt = await AsyncStorage.getItem(CACHE_KEYS.EMERGENCY_VERSION);
    if (!updatedAt) return null;
    const authorizations = await readLocalFile(FILE_PATHS.EMERGENCY_AUTHORIZATIONS);
    if (!Array.isArray(authorizations)) return null;
    return { authorizations: authorizations as EmergencyAuthorization[], updatedAt };
  } catch (error) {
    console.log("[DataUpdate] Error loading Article 53 cache:", error);
    return null;
  }
}

/** Lance la vérification et la mise à jour réglementaire en arrière-plan. */
export function checkAndUpdateInBackground(
  onUpdate?: (manifest: DataManifest) => void,
  bundleDate?: string,
  bundleEmergencyDate?: string,
): void {
  void (async () => {
    const plan = await checkForUpdate(bundleDate, bundleEmergencyDate);
    if (!plan) return;
    const success = await downloadAndCache(plan);
    if (success && onUpdate) onUpdate(plan.manifest);
  })();
}

export async function clearDataCache(): Promise<void> {
  await Promise.allSettled([
    AsyncStorage.removeItem(CACHE_KEYS.LAST_UPDATE),
    AsyncStorage.removeItem(CACHE_KEYS.REMOTE_VERSION),
    AsyncStorage.removeItem(CACHE_KEYS.EMERGENCY_VERSION),
    AsyncStorage.removeItem(CACHE_KEYS.ACTIVE_SNAPSHOT),
    FileSystem.deleteAsync(SNAPSHOTS_ROOT, { idempotent: true }),
    FileSystem.deleteAsync(FILE_PATHS.PRODUCTS, { idempotent: true }),
    FileSystem.deleteAsync(FILE_PATHS.RISK_PHRASES, { idempotent: true }),
    FileSystem.deleteAsync(FILE_PATHS.USAGES, { idempotent: true }),
    FileSystem.deleteAsync(FILE_PATHS.EMERGENCY_AUTHORIZATIONS, { idempotent: true }),
  ]);
  console.log("[DataUpdate] Regulatory cache cleared");
}
