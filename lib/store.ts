import AsyncStorage from "@react-native-async-storage/async-storage";
import { ClassifiedProduct } from "./product-service";
import { FREE_SEARCH_LIMIT, FREE_STOCK_LIMIT } from "./entitlements";
import {
  mergeSyncResponse,
  toOperation,
  type RejectedOperation,
  type SharedStockState,
} from "./shared-stock-state";
import type { ImportPlanLine } from "./stock-import";
import type { StockOperation, SyncResponse } from "@/shared/shared-stock";

const STORAGE_KEYS = {
  STOCK: "phytocheck_stock",
  SHARED_STOCK: "phytocheck_shared_stock",
  SEARCH_COUNT: "phytocheck_search_count",
  SEARCH_PERIOD: "phytocheck_search_period",
  IS_PREMIUM: "phytocheck_is_premium",
};

export { FREE_SEARCH_LIMIT, FREE_STOCK_LIMIT } from "./entitlements";

function currentSearchPeriod(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function ensureCurrentSearchPeriod(): Promise<void> {
  const period = currentSearchPeriod();
  const storedPeriod = await AsyncStorage.getItem(STORAGE_KEYS.SEARCH_PERIOD);
  if (storedPeriod !== period) {
    await AsyncStorage.setItem(STORAGE_KEYS.SEARCH_PERIOD, period);
    await AsyncStorage.setItem(STORAGE_KEYS.SEARCH_COUNT, "0");
  }
}

// Stock item (simplified product for storage)
export interface StockItem {
  amm: string;
  nom: string;
  secondaryName?: string; // Secondary name if product was found by secondary name
  classification: string;
  dateAjout: string;
  titulaire: string;
  fonctions: string;
  etat: string;
  quantite: number;
  unite: "L" | "Kg"; // Unit for quantity
}

// Get stock
export async function getStock(): Promise<StockItem[]> {
  try {
    const data = await AsyncStorage.getItem(STORAGE_KEYS.STOCK);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

let stockQueue: Promise<unknown> = Promise.resolve();

/** Une écriture à la fois : la synchronisation ne doit pas écraser une saisie. */
function withStockLock<T>(run: () => Promise<T>): Promise<T> {
  const result = stockQueue.then(run);
  stockQueue = result.catch(() => undefined);
  return result;
}

/** Stock partagé auquel ce téléphone participe, ou null. */
export async function getSharedStock(): Promise<SharedStockState | null> {
  const data = await AsyncStorage.getItem(STORAGE_KEYS.SHARED_STOCK);
  return data ? JSON.parse(data) : null;
}

async function saveStock(stock: StockItem[], shared?: SharedStockState | null): Promise<void> {
  if (!shared) {
    await AsyncStorage.setItem(STORAGE_KEYS.STOCK, JSON.stringify(stock));
    return;
  }
  // En une seule écriture : le stock affiché et ses mouvements restent cohérents.
  await AsyncStorage.multiSet([
    [STORAGE_KEYS.STOCK, JSON.stringify(stock)],
    [STORAGE_KEYS.SHARED_STOCK, JSON.stringify(shared)],
  ]);
}

/** Enregistre une modification faite sur ce téléphone et la prépare à l'envoi. */
async function saveLocalChange(
  stock: StockItem[],
  shared: SharedStockState | null,
  ...operations: StockOperation[]
): Promise<void> {
  await saveStock(stock, shared && { ...shared, pending: [...shared.pending, ...operations] });
}

function createStockItem(
  product: ClassifiedProduct,
  quantity: number,
  unite: "L" | "Kg",
  secondaryName?: string,
): StockItem {
  return {
    amm: product.amm,
    nom: product.nom,
    secondaryName: secondaryName,
    classification: product.classification,
    dateAjout: new Date().toISOString(),
    titulaire: product.titulaire,
    fonctions: product.fonctions,
    etat: product.etat,
    quantite: quantity,
    unite: unite,
  };
}

// Add to stock (or increment quantity if already present)
export async function addToStock(
  product: ClassifiedProduct,
  quantity: number = 1,
  unite: "L" | "Kg" = "L",
  secondaryName?: string,
): Promise<"added" | "incremented" | "unit_mismatch" | "limit" | "error"> {
  return withStockLock(async () => {
    const stock = await getStock();
    const shared = await getSharedStock();
    const isPremium = await getIsPremium();

    // Check if already in stock
    const existing = stock.find((item) => item.amm === product.amm);
    if (existing) {
      // Un cumul L + Kg donnerait une quantité trompeuse. Il doit être corrigé
      // par l'utilisateur avant toute écriture, quelle que soit la source d'ajout.
      if (existing.unite !== unite) {
        return "unit_mismatch" as const;
      }
      const previous = existing.quantite;
      existing.quantite = (previous || 1) + quantity;
      // Une AMM peut avoir plusieurs noms commerciaux. Conserver le nom
      // effectivement choisi afin que les recherches par matière active ne
      // marquent pas tous les alias comme étant en stock.
      existing.secondaryName = secondaryName;
      await saveLocalChange(stock, shared, toOperation(existing, existing.quantite - (previous || 0)));
      return "incremented" as const;
    }

    // Un stock partagé dépend de l'abonnement du responsable, pas de l'invité.
    if (!isPremium && !shared && stock.length >= FREE_STOCK_LIMIT) {
      return "limit" as const;
    }

    const item = createStockItem(product, quantity, unite, secondaryName);
    stock.push(item);
    await saveLocalChange(stock, shared, toOperation(item, quantity));
    return "added" as const;
  }).catch(() => "error" as const);
}

// Update quantity for a stock item
export async function updateStockQuantity(
  amm: string,
  quantity: number,
  secondaryName?: string,
): Promise<boolean> {
  return withStockLock(async () => {
    const stock = await getStock();
    const item = stock.find((candidate) => candidate.amm === amm);
    if (!item) return false;
    const previous = item.quantite || 0;
    item.quantite = Math.max(0, quantity);
    if (secondaryName?.trim()) {
      item.secondaryName = secondaryName.trim();
    }
    await saveLocalChange(
      stock.filter((candidate) => candidate !== item || item.quantite > 0),
      await getSharedStock(),
      // La différence avec ce que l'utilisateur voyait, et non le total.
      toOperation(item, item.quantite - previous),
    );
    return true;
  }).catch(() => false);
}

/**
 * Enregistre un import en une seule fois. Renvoie false, sans rien modifier, si
 * le stock a changé depuis l'aperçu validé par l'utilisateur.
 */
export async function importIntoStock(lines: readonly ImportPlanLine[]): Promise<boolean> {
  return withStockLock(async () => {
    const stock = await getStock();
    const operations: StockOperation[] = [];
    for (const line of lines) {
      const item = stock.find((candidate) => candidate.amm === line.product.amm);
      if ((item ? item.quantite || 0 : null) !== line.current || (item && item.unite !== line.unit)) return false;
      if (item) {
        item.quantite = line.result;
        operations.push(toOperation(item, line.result - (line.current ?? 0)));
      } else {
        const added = createStockItem(line.product, line.result, line.unit, line.secondaryName);
        stock.push(added);
        operations.push(toOperation(added, line.result));
      }
    }
    await saveLocalChange(stock, await getSharedStock(), ...operations.filter(({ delta }) => delta !== 0));
    return true;
  });
}

/**
 * Enregistre un recalcul de statut effectué sur la base E‑Phy active. Les
 * quantités, qui ont pu changer pendant le calcul, ne sont pas touchées.
 */
export async function replaceStock(recalculated: StockItem[]): Promise<boolean> {
  return withStockLock(async () => {
    const byAmm = new Map(recalculated.map((item) => [item.amm, item]));
    const stock = (await getStock()).map((item) => ({
      ...item,
      ...byAmm.get(item.amm),
      quantite: item.quantite,
      unite: item.unite,
      secondaryName: item.secondaryName,
    }));
    await saveStock(stock);
    return true;
  }).catch(() => false);
}

// Remove from stock
export async function removeFromStock(amm: string): Promise<boolean> {
  return withStockLock(async () => {
    const stock = await getStock();
    const item = stock.find((candidate) => candidate.amm === amm);
    if (!item) return true;
    await saveLocalChange(
      stock.filter((candidate) => candidate !== item),
      await getSharedStock(),
      toOperation(item, -(item.quantite || 0)),
    );
    return true;
  }).catch(() => false);
}

/**
 * Commence un partage. Le stock de ce téléphone est, au choix : ajouté au
 * partage ou mis de côté jusqu'à la fin.
 */
export async function startSharedStock(
  token: string,
  stockName: string,
  localStock: "add" | "set_aside",
): Promise<void> {
  await withStockLock(async () => {
    const stock = await getStock();
    const added = localStock === "add" ? stock : [];
    await saveStock(added, {
      token,
      stockName,
      status: "active",
      memberId: null,
      members: [],
      base: [],
      version: 0,
      pending: added.filter((item) => item.quantite > 0).map((item) => toOperation(item, item.quantite, Date.parse(item.dateAjout) || undefined)),
      personalStock: localStock === "set_aside" && stock.length > 0 ? stock : undefined,
    });
  });
}

/** Applique la réponse du serveur ; null si le partage a changé entre-temps. */
export async function applySharedStockSync(
  token: string,
  response: SyncResponse,
): Promise<{ state: SharedStockState; stockChanged: boolean; rejected: RejectedOperation[] } | null> {
  return withStockLock(async () => {
    const shared = await getSharedStock();
    if (shared?.token !== token) return null;
    const stock = await getStock();
    const merged = mergeSyncResponse(shared, response, stock);
    await saveStock(merged.stock, merged.state);
    return {
      state: merged.state,
      stockChanged: JSON.stringify(merged.stock) !== JSON.stringify(stock),
      rejected: merged.rejected,
    };
  });
}

/** Fin du partage : le téléphone garde sa copie, ou retrouve son stock mis de côté. */
export async function endSharedStock(token: string): Promise<"copy_kept" | "personal_restored" | null> {
  return withStockLock(async () => {
    const shared = await getSharedStock();
    if (shared?.token !== token) return null;
    if (shared.personalStock) await saveStock(shared.personalStock);
    await AsyncStorage.removeItem(STORAGE_KEYS.SHARED_STOCK);
    return shared.personalStock ? "personal_restored" : "copy_kept";
  });
}

// Check if product is in stock
export async function isInStock(amm: string): Promise<boolean> {
  const stock = await getStock();
  return stock.some((item) => item.amm === amm);
}

// Get search count
export async function getSearchCount(): Promise<number> {
  try {
    await ensureCurrentSearchPeriod();
    const data = await AsyncStorage.getItem(STORAGE_KEYS.SEARCH_COUNT);
    return data ? parseInt(data, 10) : 0;
  } catch {
    return 0;
  }
}

/** Remet le compteur à zéro pour l'aperçu Web de développement uniquement. */
export async function resetSearchCount(): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEYS.SEARCH_COUNT, "0");
  await AsyncStorage.setItem(STORAGE_KEYS.SEARCH_PERIOD, currentSearchPeriod());
}

/** Remplace le compteur local par la valeur de référence du serveur. */
export async function setSearchCountValue(count: number): Promise<void> {
  const normalized = Number.isFinite(count)
    ? Math.max(0, Math.floor(count))
    : 0;
  await AsyncStorage.setItem(STORAGE_KEYS.SEARCH_COUNT, String(normalized));
  await AsyncStorage.setItem(STORAGE_KEYS.SEARCH_PERIOD, currentSearchPeriod());
}

// Increment search count. Une recherche multiple peut compter plusieurs bidons identifiés.
export async function incrementSearchCount(
  amount: number = 1,
): Promise<number> {
  const count = await getSearchCount();
  const increment = Number.isFinite(amount)
    ? Math.max(0, Math.floor(amount))
    : 0;
  const newCount = count + increment;
  await AsyncStorage.setItem(STORAGE_KEYS.SEARCH_COUNT, String(newCount));
  return newCount;
}

// Get remaining searches
export async function getRemainingSearches(): Promise<number> {
  const isPremium = await getIsPremium();
  if (isPremium) return Infinity;
  const count = await getSearchCount();
  return Math.max(0, FREE_SEARCH_LIMIT - count);
}

// Can search
export async function canSearch(): Promise<boolean> {
  const isPremium = await getIsPremium();
  if (isPremium) return true;
  const count = await getSearchCount();
  return count < FREE_SEARCH_LIMIT;
}

// Premium status
export async function getIsPremium(): Promise<boolean> {
  try {
    const data = await AsyncStorage.getItem(STORAGE_KEYS.IS_PREMIUM);
    return data === "true";
  } catch {
    return false;
  }
}

export async function setIsPremium(value: boolean): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEYS.IS_PREMIUM, String(value));
}

// Stock statistics
export interface StockStats {
  total: number;
  homologues: number;
  ppnu: number; // retirés
  cmr: number;
  toxiques: number;
}

export async function getStockStats(): Promise<StockStats> {
  const stock = await getStock();
  return {
    total: stock.length,
    homologues: stock.filter((i) => i.classification === "homologue").length,
    ppnu: stock.filter((i) => i.classification === "retire").length,
    cmr: stock.filter((i) => i.classification === "homologue_cmr").length,
    toxiques: stock.filter((i) => i.classification === "homologue_toxique")
      .length,
  };
}
