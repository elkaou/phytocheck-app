import type { OperationResult, SharedStockItem, SharedStockMember, StockOperation, SyncResponse } from "@/shared/shared-stock";
import type { StockItem } from "./store";

/** Copie locale d'un partage. Le stock affiché = `base` + `pending`. */
export interface SharedStockState {
  token: string;
  stockName: string;
  status: SyncResponse["status"];
  memberId: string | null;
  members: SharedStockMember[];
  /** Dernier état confirmé par le serveur. */
  base: StockItem[];
  version: number;
  /** Mouvements pas encore confirmés, par exemple faits hors ligne. */
  pending: StockOperation[];
  /** Stock personnel d'un invité, mis de côté pendant le partage. */
  personalStock?: StockItem[];
  lastSyncAt?: number;
}

const round = (value: number) => Math.round(value * 1e6) / 1e6;

/** Identifiant d'un mouvement : il doit être unique, pas secret. */
export function createOperationId(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (character) => {
    const value = Math.floor(Math.random() * 16);
    return (character === "x" ? value : (value & 0x3) | 0x8).toString(16);
  });
}

/**
 * Les bornes reprennent celles du serveur (shared/shared-stock.ts) : une valeur
 * refusée bloquerait l'envoi de tous les mouvements suivants.
 */
export function toOperation(item: StockItem, delta: number, occurredAt = Date.now()): StockOperation {
  const nom = (item.nom ?? "").trim().slice(0, 300);
  return {
    id: createOperationId(),
    amm: item.amm,
    delta: Math.min(1_000_000, Math.max(-1_000_000, round(delta) || 0)),
    unite: item.unite === "Kg" ? "Kg" : "L",
    occurredAt,
    product: {
      nom: nom || item.amm,
      secondaryName: item.secondaryName?.trim().slice(0, 300) || undefined,
      classification: (item.classification ?? "").slice(0, 100),
      titulaire: (item.titulaire ?? "").slice(0, 300),
      fonctions: (item.fonctions ?? "").slice(0, 500),
      etat: (item.etat ?? "").slice(0, 100),
    },
  };
}

/** Même calcul que le serveur, pour afficher aussitôt le résultat attendu. */
export function applyOperations(base: readonly StockItem[], operations: readonly StockOperation[]): StockItem[] {
  const items = new Map(base.map((item) => [item.amm, item]));
  for (const { amm, delta, unite, occurredAt, product } of operations) {
    const current = items.get(amm);
    if (current && current.unite !== unite) continue;
    const quantite = Math.max(0, round((current?.quantite ?? 0) + delta));
    if (quantite === 0) items.delete(amm);
    else {
      const dateAjout = current?.dateAjout ?? new Date(occurredAt).toISOString();
      items.set(amm, { ...product, secondaryName: product.secondaryName, amm, quantite, unite, dateAjout });
    }
  }
  return [...items.values()];
}

/** Le statut réglementaire est recalculé sur chaque téléphone : garder le sien. */
function keepLocalStatus(items: StockItem[], local: readonly StockItem[]): StockItem[] {
  const known = new Map(local.map((item) => [item.amm, item]));
  return items.map((item) => {
    const mine = known.get(item.amm);
    return mine ? { ...item, classification: mine.classification, etat: mine.etat } : item;
  });
}

function mergeBase(base: readonly StockItem[], response: Pick<SyncResponse, "full" | "items">): StockItem[] {
  const items = new Map<string, SharedStockItem>(response.full ? [] : base.map((item) => [item.amm, item]));
  for (const item of response.items) {
    if (item.quantite > 0) items.set(item.amm, item);
    else items.delete(item.amm);
  }
  return [...items.values()];
}

export interface RejectedOperation {
  productName: string;
  reason: Exclude<OperationResult["status"], "applied">;
}

export function mergeSyncResponse(
  state: SharedStockState,
  response: SyncResponse,
  localStock: readonly StockItem[],
  now = Date.now(),
): { state: SharedStockState; stock: StockItem[]; rejected: RejectedOperation[] } {
  const handled = new Map(response.results.map((result) => [result.id, result.status]));
  const base = mergeBase(state.base, response);
  // Un mouvement ajouté pendant l'échange n'a pas de résultat : il reste en attente.
  const pending = state.pending.filter((operation) => !handled.has(operation.id));
  const rejected = state.pending.flatMap(({ id, product }): RejectedOperation[] => {
    const status = handled.get(id);
    return status && status !== "applied"
      ? [{ productName: product.secondaryName || product.nom, reason: status }]
      : [];
  });
  return {
    state: {
      ...state,
      stockName: response.stockName,
      status: response.status,
      memberId: response.memberId,
      members: response.members,
      version: response.version,
      base,
      pending,
      lastSyncAt: now,
    },
    stock: keepLocalStatus(applyOperations(base, pending), localStock),
    rejected,
  };
}
