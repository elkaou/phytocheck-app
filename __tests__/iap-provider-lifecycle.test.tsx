import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { IsolatedHookRunner } from "./helpers/isolated-hook-runner";

/**
 * Tests UNITAIRES des callbacks et effets des vrais IAPProvider/AppProvider.
 * Ce ne sont ni des tests de rendu React, ni des tests StoreKit, ni des tests
 * d'intégration réseau/DB. React.createElement/createContext sont réels, mais
 * les hooks sont isolés : setters observables, refs stables, effets explicites.
 * Les vrais iap-service, store, coordinateur et AlertGate restent utilisés.
 */
const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  getItem: vi.fn<(key: string) => Promise<string | null>>(),
  setItem: vi.fn<(key: string, value: string) => Promise<void>>(),
  removeItem: vi.fn<(key: string) => Promise<void>>(),
  alert: vi.fn(),
  initConnection: vi.fn(),
  endConnection: vi.fn(),
  fetchProducts: vi.fn(),
  getAvailablePurchases: vi.fn(),
  requestPurchase: vi.fn(),
  finishTransaction: vi.fn(),
  updatedListener: vi.fn(),
  errorListener: vi.fn(),
  removeUpdated: vi.fn(),
  removeError: vi.fn(),
  secureGet: vi.fn(),
  secureSet: vi.fn(),
  iosDeviceId: vi.fn(),
  sync: { mutateAsync: vi.fn() },
  increment: { mutateAsync: vi.fn() },
  useSyncMutation: vi.fn(),
  useIncrementMutation: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const { isolatedHooks } = await import("./helpers/isolated-hook-runner");
  return {
    ...actual,
    ...isolatedHooks,
    default: { ...actual, ...isolatedHooks },
  };
});
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Alert: { alert: mocks.alert },
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: mocks.getItem,
    setItem: mocks.setItem,
    removeItem: mocks.removeItem,
  },
}));
vi.mock("expo-iap", () => ({
  initConnection: mocks.initConnection,
  endConnection: mocks.endConnection,
  fetchProducts: mocks.fetchProducts,
  getAvailablePurchases: mocks.getAvailablePurchases,
  requestPurchase: mocks.requestPurchase,
  finishTransaction: mocks.finishTransaction,
  purchaseUpdatedListener: mocks.updatedListener,
  purchaseErrorListener: mocks.errorListener,
}));
vi.mock("expo-application", () => ({
  getIosIdForVendorAsync: mocks.iosDeviceId,
  getAndroidId: vi.fn(() => "android-unused"),
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: mocks.secureGet,
  setItemAsync: mocks.secureSet,
}));
vi.mock("../lib/trpc", () => ({
  trpc: {
    device: {
      sync: { useMutation: mocks.useSyncMutation },
      incrementSearch: { useMutation: mocks.useIncrementMutation },
    },
  },
}));

// Aucun mock des providers, de leur logique, du store ou de iap-service.
import { IAPProvider, useIAPContext } from "../lib/iap-context";
import { AppProvider, useApp } from "../lib/app-context";
import { IAP_PRODUCTS_IOS } from "../lib/iap-service";
import type { IapPurchaseEvent } from "../lib/iap-purchase-events";

type IapValue = ReturnType<typeof useIAPContext>;
type AppValue = ReturnType<typeof useApp>;
type UpdateListener = (event: IapPurchaseEvent) => Promise<void>;
type ErrorListener = (error: { code: string; message?: string }) => void;
const ACTIVE_PURCHASE_OPTIONS = {
  onlyIncludeActiveItemsIOS: true,
  alsoPublishToEventListenerIOS: false,
};
const cleaners: Array<() => void> = [];
let updateListener: UpdateListener | undefined;
let errorListener: ErrorListener | undefined;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Drainer uniquement les continuations de promesses déjà résolues. */
async function settleMicrotasks() {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

function runner<Props, Value>(provider: (props: Props) => ReactElement, props: Props) {
  const harness = new IsolatedHookRunner<Props, Value>(provider, props);
  cleaners.push(() => harness.cleanup());
  harness.render();
  harness.runEffects();
  return harness;
}

function startIap(onPremiumChange = vi.fn<(value: boolean) => void>()) {
  return runner<Parameters<typeof IAPProvider>[0], IapValue>(IAPProvider, {
    children: null,
    onPremiumChange,
  });
}

function startApp() {
  return runner<Parameters<typeof AppProvider>[0], AppValue>(AppProvider, {
    children: null,
  });
}

async function readyIap(harness: ReturnType<typeof startIap>) {
  await vi.waitFor(() => {
    expect(mocks.getAvailablePurchases).toHaveBeenCalledTimes(1);
    expect(updateListener).toBeTypeOf("function");
    expect(errorListener).toBeTypeOf("function");
  });
  await settleMicrotasks();
  expect(harness.render().connected).toBe(true);
  expect(mocks.getAvailablePurchases).toHaveBeenNthCalledWith(1, ACTIVE_PURCHASE_OPTIONS);
}

function emit(event: IapPurchaseEvent) {
  if (!updateListener) throw new Error("Listener IAP pas encore enregistré");
  return updateListener(event);
}

function purchase(overrides: Partial<IapPurchaseEvent> = {}): IapPurchaseEvent {
  return {
    productId: IAP_PRODUCTS_IOS.PREMIUM_MONTHLY,
    transactionId: "startup-transaction",
    transactionDate: Date.now() - 60_000,
    purchaseState: "purchased",
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  updateListener = undefined;
  errorListener = undefined;
  mocks.storage.clear();
  const now = new Date();
  mocks.storage.set("phytocheck_search_period", `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`);
  mocks.storage.set("phytocheck_search_count", "7");
  mocks.storage.set("phytocheck_is_premium", "false");
  mocks.getItem.mockImplementation(async (key) => mocks.storage.get(key) ?? null);
  mocks.setItem.mockImplementation(async (key, value) => { mocks.storage.set(key, value); });
  mocks.removeItem.mockImplementation(async (key) => { mocks.storage.delete(key); });
  mocks.initConnection.mockResolvedValue(true);
  mocks.endConnection.mockResolvedValue(undefined);
  mocks.fetchProducts.mockResolvedValue([
    { id: IAP_PRODUCTS_IOS.PREMIUM_MONTHLY, displayPrice: "1,99 €", price: 1.99, currency: "EUR" },
    { id: IAP_PRODUCTS_IOS.PREMIUM_YEARLY, displayPrice: "19,99 €", price: 19.99, currency: "EUR" },
  ]);
  mocks.getAvailablePurchases.mockResolvedValue([]);
  mocks.requestPurchase.mockResolvedValue(undefined);
  mocks.finishTransaction.mockResolvedValue(undefined);
  mocks.updatedListener.mockImplementation((listener: UpdateListener) => {
    updateListener = listener;
    return { remove: mocks.removeUpdated };
  });
  mocks.errorListener.mockImplementation((listener: ErrorListener) => {
    errorListener = listener;
    return { remove: mocks.removeError };
  });
  mocks.secureGet.mockResolvedValue("device-current");
  mocks.secureSet.mockResolvedValue(undefined);
  mocks.iosDeviceId.mockResolvedValue("device-idfv");
  mocks.sync.mutateAsync.mockResolvedValue({ searchCount: 7, offline: false });
  mocks.increment.mutateAsync.mockResolvedValue({ allowed: true, searchCount: 8 });
  mocks.useSyncMutation.mockReturnValue(mocks.sync);
  mocks.useIncrementMutation.mockReturnValue(mocks.increment);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  for (const cleanup of cleaners.splice(0).reverse()) cleanup();
  await settleMicrotasks();
  vi.restoreAllMocks();
});

describe("callbacks réels des providers IAP/App — React/native/réseau isolés", () => {
  it("déduplique dix événements de démarrage : finish une fois, sync true, aucune alerte, ancienne restauration ignorée", async () => {
    const automatic = deferred<IapPurchaseEvent[]>();
    mocks.getAvailablePurchases.mockReturnValueOnce(automatic.promise);
    const onPremiumChange = vi.fn();
    const iap = startIap(onPremiumChange);
    await readyIap(iap);
    const event = purchase({ isRestored: true });

    await Promise.all(Array.from({ length: 10 }, () => emit({ ...event })));
    await emit({ ...event }); // Déduplication également après finalisation.

    expect(mocks.finishTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.finishTransaction).toHaveBeenCalledWith({ purchase: event, isConsumable: false });
    expect(onPremiumChange.mock.calls).toEqual([[true]]);
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(iap.render()).toMatchObject({ isPremium: true, subscriptionType: "monthly", purchasing: false });

    automatic.resolve([]);
    await settleMicrotasks();
    expect(onPremiumChange.mock.calls).toEqual([[true]]);
    expect(iap.render().isPremium).toBe(true);
    const persisted = JSON.parse(mocks.storage.get("@phytocheck_premium_status")!);
    expect(persisted).toMatchObject({ isPremium: true, subscriptionType: "monthly" });
  });

  it("lance le nouvel achat via props.value puis confirme une seule fois le listener récent du même SKU", async () => {
    const onPremiumChange = vi.fn();
    const iap = startIap(onPremiumChange);
    await readyIap(iap);
    expect(onPremiumChange.mock.calls).toEqual([[false]]);
    onPremiumChange.mockClear();

    await iap.value.purchaseSubscription("monthly");
    expect(mocks.requestPurchase).toHaveBeenCalledWith({
      type: "subs",
      request: { apple: { sku: IAP_PRODUCTS_IOS.PREMIUM_MONTHLY } },
    });
    expect(iap.render().purchasing).toBe(true);
    const event = purchase({ transactionId: "new-explicit-transaction", transactionDate: Date.now() });
    const finalization = deferred<void>();
    mocks.finishTransaction.mockReturnValueOnce(finalization.promise);
    const events = Array.from({ length: 10 }, () => emit({ ...event }));
    await settleMicrotasks();
    expect(onPremiumChange.mock.calls).toEqual([[true]]);
    expect(mocks.finishTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.alert).not.toHaveBeenCalled(); // Confirmation après finish uniquement.
    expect(iap.render().purchasing).toBe(true);

    finalization.resolve(undefined);
    await Promise.all(events);
    await emit({ ...event });
    expect(mocks.alert).toHaveBeenCalledTimes(1);
    expect(mocks.alert).toHaveBeenCalledWith(
      "Abonnement activé", expect.stringContaining("mensuel"),
      [{ text: "OK", onPress: expect.any(Function) }],
      { cancelable: false, onDismiss: expect.any(Function) },
    );
    expect(onPremiumChange.mock.calls).toEqual([[true]]);
    expect(iap.render()).toMatchObject({ isPremium: true, purchasing: false });
  });

  it("ne propage pas false quand une restauration manuelle réussit avant l’auto-restauration vide différée", async () => {
    const automatic = deferred<IapPurchaseEvent[]>();
    mocks.getAvailablePurchases.mockReturnValueOnce(automatic.promise);
    const onPremiumChange = vi.fn();
    const iap = startIap(onPremiumChange);
    await readyIap(iap);
    mocks.getAvailablePurchases.mockResolvedValueOnce([purchase({ isRestored: true })]);

    await iap.value.restorePurchases();
    expect(mocks.getAvailablePurchases).toHaveBeenNthCalledWith(2, ACTIVE_PURCHASE_OPTIONS);
    expect(onPremiumChange.mock.calls).toEqual([[true]]);
    expect(mocks.alert).toHaveBeenCalledTimes(1);
    expect(mocks.alert.mock.calls[0][0]).toBe("Abonnement restauré");

    automatic.resolve([]);
    await settleMicrotasks();
    expect(onPremiumChange.mock.calls).toEqual([[true]]);
    expect(iap.render()).toMatchObject({ isPremium: true, subscriptionType: "monthly" });
    expect(mocks.finishTransaction).not.toHaveBeenCalled();
    expect(JSON.parse(mocks.storage.get("@phytocheck_premium_status")!).isPremium).toBe(true);
  });

  it("AppProvider conserve Premium true après l’ancien ip=false de Promise.all et poursuit l’initialisation du compteur", async () => {
    const count = deferred<string | null>();
    mocks.getItem.mockImplementation((key) => key === "phytocheck_search_count"
      ? count.promise
      : Promise.resolve(mocks.storage.get(key) ?? null));
    const app = startApp();
    await settleMicrotasks();
    expect(mocks.getItem).toHaveBeenCalledWith("phytocheck_is_premium");
    expect(mocks.getItem).toHaveBeenCalledWith("phytocheck_search_count");
    expect(mocks.secureGet).not.toHaveBeenCalled();

    await app.value.setPremium(true);
    expect(app.render()).toMatchObject({ isPremium: true, deviceId: null });
    expect(mocks.storage.get("phytocheck_is_premium")).toBe("true");
    mocks.sync.mutateAsync.mockResolvedValue({ searchCount: 11, offline: false });
    count.resolve("7");
    await vi.waitFor(() => expect(app.render().searchCount).toBe(11));
    app.runEffects(); // Rejouer explicitement le sync true après découverte de deviceId.
    await settleMicrotasks();

    expect(app.render()).toMatchObject({ isPremium: true, searchCount: 11, deviceId: "device-current", remainingSearches: Infinity, stockLimit: Infinity });
    expect(app.stateWrites.filter(({ value }) => typeof value === "boolean").map(({ value }) => value)).toEqual([true]);
    expect(mocks.storage.get("phytocheck_search_count")).toBe("11");
    expect(mocks.sync.mutateAsync).toHaveBeenCalledWith({ deviceId: "device-current", isPremium: false, allowDowngrade: false });
    expect(mocks.sync.mutateAsync).toHaveBeenCalledWith({ deviceId: "device-current", isPremium: true, allowDowngrade: true });
  });

  it("transmet la preuve d’achat au serveur et retire Premium si le store la dément", async () => {
    mocks.getAvailablePurchases.mockResolvedValue([purchase({ purchaseToken: "transaction-signee" })]);
    const app = startApp();
    await vi.waitFor(() => expect(app.render().deviceId).toBe("device-current"));
    const iap = startIap(vi.fn((value: boolean) => void app.render().setPremium(value)));
    await readyIap(iap);
    await vi.waitFor(() => expect(mocks.sync.mutateAsync).toHaveBeenCalledWith({
      deviceId: "device-current", isPremium: true, allowDowngrade: true,
      proof: { platform: "ios", token: "transaction-signee" },
    }));
    expect(app.render().isPremium).toBe(true);

    mocks.sync.mutateAsync.mockResolvedValue({ searchCount: 7, offline: false, revoked: true });
    await app.render().setPremium(true);
    expect(app.render().isPremium).toBe(false);
    expect(mocks.storage.get("phytocheck_is_premium")).toBe("false");
  });

  it("le listener d’annulation user-cancelled n’alerte pas et termine purchasing", async () => {
    const iap = startIap();
    await readyIap(iap);
    await iap.value.purchaseSubscription("monthly");
    expect(iap.render().purchasing).toBe(true);

    errorListener!({ code: "user-cancelled", message: "Annulation utilisateur" });
    expect(iap.render().purchasing).toBe(false);
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(mocks.finishTransaction).not.toHaveBeenCalled();
    await iap.value.purchaseSubscription("monthly");
    expect(mocks.requestPurchase).toHaveBeenCalledTimes(2); // Intention annulée libérée.
    expect(iap.render().purchasing).toBe(true);
  });

  it("le listener installé utilise le nouveau setPremium et la nouvelle mutation après deviceId/rerender", async () => {
    const device = deferred<string | null>();
    mocks.secureGet.mockReturnValueOnce(device.promise);
    const app = startApp();
    await vi.waitFor(() => expect(mocks.secureGet).toHaveBeenCalledTimes(1));
    const oldSetPremium = app.value.setPremium;
    const oldCallback = vi.fn((value: boolean) => { void oldSetPremium(value); });
    const iap = startIap(oldCallback);
    await readyIap(iap);
    await settleMicrotasks();
    oldCallback.mockClear();
    const installedListener = updateListener;
    const currentMutation = { mutateAsync: vi.fn().mockResolvedValue({ searchCount: 7, offline: false }) };
    mocks.useSyncMutation.mockReturnValue(currentMutation);

    device.resolve("device-after-init");
    await vi.waitFor(() => expect(app.render().deviceId).toBe("device-after-init"));
    app.runEffects();
    await settleMicrotasks();
    const newSetPremium = app.render().setPremium;
    expect(newSetPremium).not.toBe(oldSetPremium);
    const currentCallback = vi.fn((value: boolean) => { void newSetPremium(value); });
    iap.render({ children: null, onPremiumChange: currentCallback });
    iap.runEffects();
    currentMutation.mutateAsync.mockClear();
    mocks.sync.mutateAsync.mockClear();

    expect(updateListener).toBe(installedListener);
    expect(mocks.updatedListener).toHaveBeenCalledTimes(1);
    await emit(purchase({ transactionId: "after-rerender" }));
    await settleMicrotasks();

    expect(oldCallback).not.toHaveBeenCalled();
    expect(currentCallback.mock.calls).toEqual([[true]]);
    expect(currentMutation.mutateAsync).toHaveBeenCalledTimes(1);
    expect(currentMutation.mutateAsync).toHaveBeenCalledWith({ deviceId: "device-after-init", isPremium: true, allowDowngrade: true });
    expect(mocks.sync.mutateAsync).not.toHaveBeenCalled();
    expect(app.render().isPremium).toBe(true);
    expect(mocks.updatedListener).toHaveBeenCalledTimes(1);
    expect(mocks.errorListener).toHaveBeenCalledTimes(1);
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it("un ancien cache Premium false différé n’écrase pas la confirmation du listener", async () => {
    const cached = deferred<string | null>();
    const automatic = deferred<IapPurchaseEvent[]>();
    mocks.getItem.mockImplementation((key) => key === "@phytocheck_premium_status"
      ? cached.promise
      : Promise.resolve(mocks.storage.get(key) ?? null));
    mocks.getAvailablePurchases.mockReturnValueOnce(automatic.promise);
    const onPremiumChange = vi.fn();
    const iap = startIap(onPremiumChange);
    await readyIap(iap);
    await emit(purchase());

    cached.resolve(JSON.stringify({ isPremium: false, subscriptionType: null, transactionDate: "old-cache" }));
    automatic.resolve([]);
    await settleMicrotasks();
    expect(iap.render()).toMatchObject({ isPremium: true, subscriptionType: "monthly" });
    expect(onPremiumChange.mock.calls).toEqual([[true]]);
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it("la vraie AlertGate bloque des erreurs répétées puis se libère par le bouton et le cleanup retire les listeners", async () => {
    const iap = startIap();
    await readyIap(iap);
    const installedListener = updateListener!;
    for (let index = 0; index < 10; index += 1) {
      errorListener!({ code: "synthetic-network-error", message: "Erreur simulée" });
    }
    expect(mocks.alert).toHaveBeenCalledTimes(1);
    mocks.alert.mock.calls[0][2][0].onPress();
    errorListener!({ code: "synthetic-network-error" });
    expect(mocks.alert).toHaveBeenCalledTimes(2);

    iap.cleanup();
    await settleMicrotasks();
    expect(mocks.removeUpdated).toHaveBeenCalledTimes(1);
    expect(mocks.removeError).toHaveBeenCalledTimes(1);
    expect(mocks.endConnection).toHaveBeenCalledTimes(1);
    await installedListener(purchase({ transactionId: "after-cleanup" }));
    expect(mocks.finishTransaction).not.toHaveBeenCalled();
  });
});
