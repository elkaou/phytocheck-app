import { describe, expect, it, vi } from "vitest";
import {
  IapAlertGate,
  IapPurchaseEventCoordinator,
  type IapPurchaseEvent,
} from "../lib/iap-purchase-events";

const MONTHLY = "phytocheck.premium.mois";
const YEARLY = "phytocheck.premium.an";
const STARTED_AT = 1_700_000_000_000;

function purchase(overrides: Partial<IapPurchaseEvent> = {}): IapPurchaseEvent {
  return {
    productId: MONTHLY,
    transactionId: "transaction-1",
    transactionDate: STARTED_AT,
    purchaseState: "purchased",
    ...overrides,
  };
}

function actions() {
  return {
    activate: vi.fn(async () => {}),
    finish: vi.fn(async () => {}),
    confirm: vi.fn(() => {}),
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function expectSilentSuccess(callbacks: ReturnType<typeof actions>, count = 1) {
  expect(callbacks.activate).toHaveBeenCalledTimes(count);
  expect(callbacks.finish).toHaveBeenCalledTimes(count);
  expect(callbacks.confirm).not.toHaveBeenCalled();
}

function expectNoProcessing(callbacks: ReturnType<typeof actions>) {
  expect(callbacks.activate).not.toHaveBeenCalled();
  expect(callbacks.finish).not.toHaveBeenCalled();
  expect(callbacks.confirm).not.toHaveBeenCalled();
}

describe("IapPurchaseEventCoordinator", () => {
  it("partage le traitement de dix événements identiques au démarrage sans confirmation", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    const activation = deferred();
    callbacks.activate.mockImplementation(() => activation.promise);

    const tasks = Array.from({ length: 10 }, () =>
      coordinator.process(purchase(), callbacks),
    );
    for (const task of tasks) expect(task).toBe(tasks[0]);
    await Promise.resolve();
    expect(callbacks.activate).toHaveBeenCalledTimes(1);
    expect(callbacks.finish).not.toHaveBeenCalled();
    expect(callbacks.confirm).not.toHaveBeenCalled();

    activation.resolve();
    await Promise.all(tasks);
    expectSilentSuccess(callbacks);
    expect(coordinator.hasPendingPurchase()).toBe(false);
  });

  it("ignore les répétitions après une finalisation réussie", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const first = actions();
    const repeated = actions();

    await coordinator.process(purchase(), first);
    await Promise.all(
      Array.from({ length: 10 }, () => coordinator.process(purchase(), repeated)),
    );

    expectSilentSuccess(first);
    expectNoProcessing(repeated);
  });

  it("traite individuellement les transactions historiques distinctes sans confirmation", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();

    await Promise.all(
      Array.from({ length: 3 }, (_, index) =>
        coordinator.process(
          purchase({
            transactionId: `historical-${index}`,
            transactionDate: STARTED_AT - 100_000,
            isRestored: true,
          }),
          callbacks,
        ),
      ),
    );

    expectSilentSuccess(callbacks, 3);
  });

  it("confirme une seule fois l’achat explicite récent du SKU demandé après finish", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    const finalization = deferred();
    const order: string[] = [];
    callbacks.activate.mockImplementation(async () => { order.push("activate"); });
    callbacks.finish.mockImplementation(() => {
      order.push("finish-start");
      return finalization.promise.then(() => { order.push("finish-done"); });
    });
    callbacks.confirm.mockImplementation(() => {
      expect(coordinator.hasPendingPurchase()).toBe(false);
      order.push("confirm");
    });
    expect(coordinator.beginPurchase(MONTHLY, STARTED_AT)).toBe(true);

    const tasks = Array.from({ length: 10 }, () =>
      coordinator.process(purchase({ transactionDate: STARTED_AT + 100 }), callbacks),
    );
    // L’activation est résolue, mais la finalisation reste explicitement bloquée.
    await Promise.resolve();
    await Promise.resolve();
    expect(callbacks.activate).toHaveBeenCalledTimes(1);
    expect(callbacks.finish).toHaveBeenCalledTimes(1);
    expect(callbacks.confirm).not.toHaveBeenCalled();
    expect(coordinator.hasPendingPurchase()).toBe(true);

    finalization.resolve();
    await Promise.all(tasks);
    await coordinator.process(purchase({ transactionDate: STARTED_AT + 100 }), callbacks);

    expect(callbacks.activate).toHaveBeenCalledTimes(1);
    expect(callbacks.finish).toHaveBeenCalledTimes(1);
    expect(callbacks.confirm).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["activate", "finish-start", "finish-done", "confirm"]);
  });

  it("accepte la tolérance d’une seconde de la date StoreKit", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    coordinator.beginPurchase(MONTHLY, STARTED_AT);

    await coordinator.process(purchase({ transactionDate: STARTED_AT - 1000 }), callbacks);

    expect(callbacks.finish).toHaveBeenCalledTimes(1);
    expect(callbacks.confirm).toHaveBeenCalledTimes(1);
    expect(coordinator.hasPendingPurchase()).toBe(false);
  });

  const unrelatedEvents: Array<[string, Partial<IapPurchaseEvent>]> = [
    ["historique", { transactionDate: STARTED_AT - 1001 }],
    ["autre SKU", { productId: YEARLY }],
    ["renouvellement", { transactionReasonIOS: "renewal" }],
    ["renouvellement en majuscules", { transactionReasonIOS: "RENEWAL" }],
    ["raison restored", { transactionReasonIOS: "restored" }],
    ["raison restore", { transactionReasonIOS: "restore" }],
    ["marqueur isRestored", { isRestored: true }],
    ["date absente", { transactionDate: undefined }],
    ["date null", { transactionDate: null }],
    ["date NaN", { transactionDate: Number.NaN }],
    ["date infinie", { transactionDate: Number.POSITIVE_INFINITY }],
  ];

  it.each(unrelatedEvents)(
    "traite un événement %s sans confirmation ni consommation de l’intention",
    async (_label, overrides) => {
      const coordinator = new IapPurchaseEventCoordinator();
      const unrelated = actions();
      const requested = actions();
      coordinator.beginPurchase(MONTHLY, STARTED_AT);

      await coordinator.process(purchase(overrides), unrelated);

      expectSilentSuccess(unrelated);
      expect(coordinator.hasPendingPurchase()).toBe(true);
      expect(coordinator.beginPurchase(YEARLY, STARTED_AT)).toBe(false);

      await coordinator.process(
        purchase({ transactionId: "requested-transaction", transactionDate: STARTED_AT + 100 }),
        requested,
      );
      expect(requested.activate).toHaveBeenCalledTimes(1);
      expect(requested.finish).toHaveBeenCalledTimes(1);
      expect(requested.confirm).toHaveBeenCalledTimes(1);
      expect(coordinator.hasPendingPurchase()).toBe(false);
    },
  );

  it("traite deux transactions récentes distinctes mais ne consomme l’intention qu’une fois", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    coordinator.beginPurchase(MONTHLY, STARTED_AT);

    await Promise.all([
      coordinator.process(purchase({ transactionId: "recent-1" }), callbacks),
      coordinator.process(purchase({ transactionId: "recent-2" }), callbacks),
    ]);

    expect(callbacks.activate).toHaveBeenCalledTimes(2);
    expect(callbacks.finish).toHaveBeenCalledTimes(2);
    expect(callbacks.confirm).toHaveBeenCalledTimes(1);
    expect(coordinator.hasPendingPurchase()).toBe(false);
  });

  it("permet un retry après un finish rejeté, sans confirmation avant sa réussite", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    const failure = new Error("synthetic finish failure");
    callbacks.finish.mockRejectedValueOnce(failure);
    coordinator.beginPurchase(MONTHLY, STARTED_AT);

    const tasks = Array.from({ length: 10 }, () => coordinator.process(purchase(), callbacks));
    const results = await Promise.allSettled(tasks);
    for (const result of results) expect(result).toEqual({ status: "rejected", reason: failure });
    expect(callbacks.activate).toHaveBeenCalledTimes(1);
    expect(callbacks.finish).toHaveBeenCalledTimes(1);
    expect(callbacks.confirm).not.toHaveBeenCalled();
    expect(coordinator.hasPendingPurchase()).toBe(true);

    await coordinator.process(purchase(), callbacks);
    await coordinator.process(purchase(), callbacks);

    expect(callbacks.activate).toHaveBeenCalledTimes(2);
    expect(callbacks.finish).toHaveBeenCalledTimes(2);
    expect(callbacks.confirm).toHaveBeenCalledTimes(1);
    expect(coordinator.hasPendingPurchase()).toBe(false);
  });

  it("n’acquitte pas une activation échouée et laisse retenter la transaction", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    callbacks.activate.mockRejectedValueOnce(new Error("synthetic activation failure"));

    await expect(coordinator.process(purchase(), callbacks)).rejects.toThrow("synthetic activation failure");
    expect(callbacks.finish).not.toHaveBeenCalled();
    await coordinator.process(purchase(), callbacks);
    expect(callbacks.activate).toHaveBeenCalledTimes(2);
    expect(callbacks.finish).toHaveBeenCalledTimes(1);
    expect(callbacks.confirm).not.toHaveBeenCalled();
  });

  it.each(["pending", "unknown"])("n’active ni n’acquitte l’état %s", async (purchaseState) => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    coordinator.beginPurchase(MONTHLY, STARTED_AT);

    await coordinator.process(purchase({ purchaseState }), callbacks);

    expectNoProcessing(callbacks);
    expect(coordinator.hasPendingPurchase()).toBe(true);
    // Le même identifiant devenu purchased doit rester traitable.
    await coordinator.process(purchase(), callbacks);
    expect(callbacks.activate).toHaveBeenCalledTimes(1);
    expect(callbacks.finish).toHaveBeenCalledTimes(1);
    expect(callbacks.confirm).toHaveBeenCalledTimes(1);
  });

  const fallbackEvents: Array<[string, Partial<IapPurchaseEvent>]> = [
    ["id", { transactionId: undefined, id: "fallback-id" }],
    ["id si transactionId vide", { transactionId: "", id: "fallback-id" }],
    ["token daté", { transactionId: undefined, purchaseToken: "synthetic-token" }],
    ["token sans date", { transactionId: undefined, purchaseToken: "synthetic-token", transactionDate: undefined }],
  ];

  it.each(fallbackEvents)("déduplique grâce à la clé fallback %s", async (_label, overrides) => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    const event = purchase(overrides);

    await Promise.all(Array.from({ length: 10 }, () => coordinator.process({ ...event }, callbacks)));
    await coordinator.process({ ...event }, callbacks);

    expectSilentSuccess(callbacks);
  });

  it("privilégie transactionId même si les identifiants secondaires varient", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();

    await coordinator.process(purchase({ id: "id-1", purchaseToken: "token-1" }), callbacks);
    await coordinator.process(purchase({ id: "id-2", purchaseToken: "token-2", transactionDate: STARTED_AT + 100 }), callbacks);

    expectSilentSuccess(callbacks);
  });

  it("distingue deux dates de transaction pour un même token fallback", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    const event = purchase({ transactionId: undefined, purchaseToken: "synthetic-token" });

    await Promise.all([
      coordinator.process(event, callbacks),
      coordinator.process({ ...event, transactionDate: STARTED_AT + 1000 }, callbacks),
    ]);

    expectSilentSuccess(callbacks, 2);
  });

  it("n’active ni n’acquitte arbitrairement un SKU sans clé identifiable", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    coordinator.beginPurchase(MONTHLY, STARTED_AT);

    await coordinator.process(purchase({ transactionId: undefined }), callbacks);
    await coordinator.process(purchase({ transactionId: "", id: "", purchaseToken: "" }), callbacks);

    expectNoProcessing(callbacks);
    expect(coordinator.hasPendingPurchase()).toBe(true);
  });

  it("refuse un double begin et permet une nouvelle intention après cancel", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const oldSku = actions();
    const newSku = actions();

    expect(coordinator.beginPurchase(MONTHLY, STARTED_AT)).toBe(true);
    expect(coordinator.beginPurchase(YEARLY, STARTED_AT)).toBe(false);
    expect(coordinator.hasPendingPurchase()).toBe(true);
    coordinator.cancelPurchase();
    expect(coordinator.hasPendingPurchase()).toBe(false);
    expect(coordinator.beginPurchase(YEARLY, STARTED_AT)).toBe(true);

    await coordinator.process(purchase(), oldSku);
    expectSilentSuccess(oldSku);
    expect(coordinator.hasPendingPurchase()).toBe(true);
    await coordinator.process(purchase({ productId: YEARLY }), newSku);
    expect(newSku.confirm).toHaveBeenCalledTimes(1);
    expect(coordinator.hasPendingPurchase()).toBe(false);
  });

  it("ne confirme pas une intention annulée pendant la finalisation", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    const finalization = deferred();
    callbacks.finish.mockImplementation(() => finalization.promise);
    coordinator.beginPurchase(MONTHLY, STARTED_AT);

    const task = coordinator.process(purchase(), callbacks);
    await Promise.resolve();
    await Promise.resolve();
    expect(callbacks.finish).toHaveBeenCalledTimes(1);
    coordinator.cancelPurchase();
    finalization.resolve();
    await task;

    expectSilentSuccess(callbacks);
    expect(coordinator.hasPendingPurchase()).toBe(false);
  });

  it("déduplique aussi un événement réentrant depuis le callback activate", async () => {
    const coordinator = new IapPurchaseEventCoordinator();
    const callbacks = actions();
    let reentrantTask: Promise<void> | undefined;
    callbacks.activate.mockImplementation(async () => {
      reentrantTask = coordinator.process(purchase(), callbacks);
    });

    const task = coordinator.process(purchase(), callbacks);
    await task;

    expect(reentrantTask).toBe(task);
    expectSilentSuccess(callbacks);
  });
});

describe("IapAlertGate", () => {
  it("ne présente qu’une alerte sur dix appels et réautorise la suivante après release", () => {
    const gate = new IapAlertGate();
    const releases: Array<() => void> = [];
    const present = vi.fn((release: () => void) => { releases.push(release); });

    const results = Array.from({ length: 10 }, () => gate.show(present));

    expect(results).toEqual([true, ...Array(9).fill(false)]);
    expect(present).toHaveBeenCalledTimes(1);
    expect(releases).toHaveLength(1);
    releases[0]();

    expect(gate.show(present)).toBe(true);
    expect(present).toHaveBeenCalledTimes(2);
    expect(gate.show(present)).toBe(false);
    releases[1]();
    expect(gate.show(present)).toBe(true);
    expect(present).toHaveBeenCalledTimes(3);
  });

  it("libère la garde si la présentation lève une erreur", () => {
    const gate = new IapAlertGate();
    const failure = new Error("synthetic presentation failure");
    const failingPresent = vi.fn(() => { throw failure; });
    const present = vi.fn((_release: () => void) => {});

    expect(() => gate.show(failingPresent)).toThrow(failure);
    expect(gate.show(present)).toBe(true);
    expect(present).toHaveBeenCalledTimes(1);
  });
});
