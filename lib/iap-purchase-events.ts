/** Coordination des notifications IAP, sans dépendance à React ou aux stores. */
export interface IapPurchaseEvent {
  productId: string;
  transactionId?: string | null;
  id?: string | null;
  purchaseToken?: string | null;
  transactionDate?: number | null;
  purchaseState?: string;
  transactionReasonIOS?: string | null;
  isRestored?: boolean;
}

interface PurchaseIntent {
  productId: string;
  startedAt: number;
}

export interface PurchaseEventActions {
  activate: () => Promise<void>;
  finish: () => Promise<void>;
  confirm: () => void;
}

export function getIapTransactionKey(
  purchase: IapPurchaseEvent,
): string | null {
  const id = purchase.transactionId || purchase.id;
  if (id) return `${purchase.productId}:transaction:${id}`;
  // Android peut exposer seulement le token. Ne jamais le journaliser.
  if (purchase.purchaseToken) {
    return `${purchase.productId}:token:${purchase.purchaseToken}:${purchase.transactionDate ?? ""}`;
  }
  // Un SKU seul ne permet pas de distinguer deux achats/renouvellements.
  return null;
}

export class IapPurchaseEventCoordinator {
  private intent: PurchaseIntent | null = null;
  private readonly completed = new Set<string>();
  private readonly inFlight = new Map<string, Promise<void>>();

  beginPurchase(productId: string, startedAt = Date.now()): boolean {
    if (this.intent) return false;
    this.intent = { productId, startedAt };
    return true;
  }

  cancelPurchase(): void {
    this.intent = null;
  }

  hasPendingPurchase(): boolean {
    return this.intent !== null;
  }

  process(
    purchase: IapPurchaseEvent,
    actions: PurchaseEventActions,
  ): Promise<void> {
    if (purchase.purchaseState && purchase.purchaseState !== "purchased") {
      return Promise.resolve();
    }
    const key = getIapTransactionKey(purchase);
    if (!key || this.completed.has(key)) return Promise.resolve();
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const intent = this.intent;
    const date = purchase.transactionDate;
    const reason = purchase.transactionReasonIOS?.toLowerCase();
    const isRequestedPurchase =
      !!intent &&
      purchase.productId === intent.productId &&
      typeof date === "number" &&
      Number.isFinite(date) &&
      // Tolérance de résolution de la date StoreKit (une seconde).
      date >= intent.startedAt - 1000 &&
      purchase.isRestored !== true &&
      reason !== "renewal" &&
      reason !== "restored" &&
      reason !== "restore";

    // Enregistrer la promesse avant toute opération native ou asynchrone : un
    // même événement réentrant ne doit jamais finaliser la transaction deux fois.
    const task = Promise.resolve()
      .then(async () => {
        await actions.activate();
        await actions.finish();
        this.completed.add(key);
        if (isRequestedPurchase && this.intent === intent) {
          this.intent = null;
          actions.confirm();
        }
      })
      .finally(() => {
        this.inFlight.delete(key);
      });
    this.inFlight.set(key, task);
    return task;
  }
}

/** Une alerte IAP visible à la fois ; pas de file de popups à fermer ensuite. */
export class IapAlertGate {
  private visible = false;

  show(present: (release: () => void) => void): boolean {
    if (this.visible) return false;
    this.visible = true;
    try {
      present(() => {
        this.visible = false;
      });
    } catch (error) {
      this.visible = false;
      throw error;
    }
    return true;
  }
}
