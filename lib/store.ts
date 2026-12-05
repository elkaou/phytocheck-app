import AsyncStorage from "@react-native-async-storage/async-storage";
import { ClassifiedProduct } from "./product-service";
import { FREE_SEARCH_LIMIT, FREE_STOCK_LIMIT } from "./entitlements";

const STORAGE_KEYS = {
  STOCK: "phytocheck_stock",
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

// Add to stock (or increment quantity if already present)
export async function addToStock(
  product: ClassifiedProduct,
  quantity: number = 1,
  unite: "L" | "Kg" = "L",
  secondaryName?: string,
): Promise<"added" | "incremented" | "unit_mismatch" | "limit" | "error"> {
  try {
    const stock = await getStock();
    const isPremium = await getIsPremium();

    // Check if already in stock
    const existingIndex = stock.findIndex((item) => item.amm === product.amm);
    if (existingIndex >= 0) {
      // Un cumul L + Kg donnerait une quantité trompeuse. Il doit être corrigé
      // par l'utilisateur avant toute écriture, quelle que soit la source d'ajout.
      if (stock[existingIndex].unite !== unite) {
        return "unit_mismatch";
      }
      // Increment quantity
      stock[existingIndex].quantite =
        (stock[existingIndex].quantite || 1) + quantity;
      // Une AMM peut avoir plusieurs noms commerciaux. Conserver le nom
      // effectivement choisi afin que les recherches par matière active ne
      // marquent pas tous les alias comme étant en stock.
      stock[existingIndex].secondaryName = secondaryName;
      await AsyncStorage.setItem(STORAGE_KEYS.STOCK, JSON.stringify(stock));
      return "incremented";
    }

    // Check limit for new products
    if (!isPremium && stock.length >= FREE_STOCK_LIMIT) {
      return "limit";
    }

    const item: StockItem = {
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

    stock.push(item);
    await AsyncStorage.setItem(STORAGE_KEYS.STOCK, JSON.stringify(stock));
    return "added";
  } catch {
    return "error";
  }
}

// Update quantity for a stock item
export async function updateStockQuantity(
  amm: string,
  quantity: number,
  secondaryName?: string,
): Promise<boolean> {
  try {
    const stock = await getStock();
    const index = stock.findIndex((item) => item.amm === amm);
    if (index < 0) return false;
    stock[index].quantite = Math.max(0, quantity);
    if (secondaryName?.trim()) {
      stock[index].secondaryName = secondaryName.trim();
    }
    if (stock[index].quantite === 0) {
      stock.splice(index, 1);
    }
    await AsyncStorage.setItem(STORAGE_KEYS.STOCK, JSON.stringify(stock));
    return true;
  } catch {
    return false;
  }
}

// Remplace le stock après un recalcul de statut effectué sur la base E‑Phy active.
export async function replaceStock(stock: StockItem[]): Promise<boolean> {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.STOCK, JSON.stringify(stock));
    return true;
  } catch {
    return false;
  }
}

// Remove from stock
export async function removeFromStock(amm: string): Promise<boolean> {
  try {
    const stock = await getStock();
    const filtered = stock.filter((item) => item.amm !== amm);
    await AsyncStorage.setItem(STORAGE_KEYS.STOCK, JSON.stringify(filtered));
    return true;
  } catch {
    return false;
  }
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
