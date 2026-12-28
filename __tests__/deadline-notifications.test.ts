import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  scheduled: new Map<string, { date: number; body: string }>(),
  granted: true,
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => mocks.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void mocks.storage.set(key, value),
  },
}));
vi.mock("expo-notifications", () => ({
  SchedulableTriggerInputTypes: { DATE: "date" },
  getPermissionsAsync: async () => ({ granted: mocks.granted }),
  getAllScheduledNotificationsAsync: async () => [...mocks.scheduled.keys()].map((identifier) => ({ identifier })),
  cancelScheduledNotificationAsync: async (id: string) => void mocks.scheduled.delete(id),
  scheduleNotificationAsync: async (request: any) =>
    void mocks.scheduled.set(request.identifier, { date: request.trigger.date, body: request.content.body }),
}));

import {
  getStockDeadlines,
  MAX_SCHEDULED_NOTIFICATIONS,
  planDeadlineNotifications,
  type StockDeadline,
} from "@/lib/deadline-notifications";
import { saveNotificationSettings, syncDeadlineNotifications } from "@/lib/deadline-notifications-service";
import type { ProductUsage } from "@/lib/data-context";
import type { Product } from "@/lib/product-service";
import type { StockItem } from "@/lib/store";

const item = (amm: string, nom = "Produit"): StockItem => ({
  amm, nom, classification: "retire", dateAjout: "", titulaire: "", fonctions: "", etat: "RETIRE", quantite: 1, unite: "L",
});
const product = (amm: string, overrides: Partial<Product> = {}): Product => ({
  amm, nom: "Produit", nomsSecondaires: "", titulaire: "", gammeUsage: "", substancesActives: "", fonctions: "",
  formulation: "", etat: "AUTORISE", dateRetrait: "", dateAutorisation: "", ...overrides,
});
const retired = (end: string): ProductUsage => ({
  culture: "Blé", etat: "Retrait", regulatory_dates_known: true, date_retrait_usage: "2026-01-01", date_fin_utilisation: end,
});
const active: ProductUsage = { culture: "Orge", etat: "Autorisé" };
const at = (year: number, month: number, day: number, hour = 12) => new Date(year, month - 1, day, hour).getTime();
const deadline = (date: string, amm = "9000001"): StockDeadline => ({ amm, productName: "Produit", date, kind: "all_usages" });

describe("échéances du stock", () => {
  const today = "2026-12-28";

  it("distingue la fin de certains usages de la fin de tous les usages", () => {
    const usages = {
      "9000001": [retired("2027-05-31"), active],
      "9000002": [retired("2027-01-15"), retired("2027-05-31")],
    };
    const result = getStockDeadlines([item("9000001"), item("9000002")], [product("9000001"), product("9000002")], usages, today);
    expect(result.map(({ amm, date, kind }) => [amm, date, kind])).toEqual([
      ["9000002", "2027-01-15", "some_usages"],
      ["9000001", "2027-05-31", "some_usages"],
      ["9000002", "2027-05-31", "all_usages"],
    ]);
  });

  it("n’annonce jamais une fin totale si un usage est incertain", () => {
    const usages = { "9000001": [retired("2027-05-31"), { culture: "Vigne", etat: "Retrait", regulatory_dates_known: false }] };
    expect(getStockDeadlines([item("9000001")], [product("9000001")], usages, today)[0].kind).toBe("some_usages");
  });

  it("ignore les dates passées et les produits hors du stock", () => {
    const usages = { "9000001": [retired("2026-12-27")], "9000002": [retired("2027-05-31")] };
    expect(getStockDeadlines([item("9000001")], [product("9000001"), product("9000002")], usages, today)).toEqual([]);
  });

  it("retient le retrait à venir d’un produit autorisé", () => {
    expect(getStockDeadlines([item("9000001")], [product("9000001", { dateRetrait: "10/03/2027" })], { "9000001": [active] }, today))
      .toEqual([expect.objectContaining({ date: "2027-03-10", kind: "withdrawal" })]);
  });
});

describe("programmation", () => {
  const now = at(2026, 12, 28);

  it("prévient à 9 h, le nombre de jours choisi avant l’échéance", () => {
    expect(planDeadlineNotifications([deadline("2027-05-31")], 30, {}, now).notifications[0].fireAt).toBe(at(2027, 5, 1, 9));
    expect(planDeadlineNotifications([deadline("2027-05-31")], 90, {}, now).notifications[0].fireAt).toBe(at(2027, 3, 2, 9));
  });

  it("rattrape une seule fois un délai déjà entamé", () => {
    const first = planDeadlineNotifications([deadline("2027-01-15")], 90, {}, now);
    expect(first.notifications[0].fireAt).toBe(at(2026, 12, 29, 9));
    const reopened = planDeadlineNotifications([deadline("2027-01-15")], 90, first.history, at(2026, 12, 29, 8));
    expect(reopened.notifications).toEqual(first.notifications);
    const afterwards = planDeadlineNotifications([deadline("2027-01-15")], 90, reopened.history, at(2026, 12, 29, 10));
    expect(afterwards.notifications).toEqual([]);
    expect(planDeadlineNotifications([deadline("2027-01-15")], 90, afterwards.history, at(2026, 12, 30)).notifications).toEqual([]);
  });

  it("prévient de nouveau si le délai change et oublie les échéances dépassées", () => {
    const sent = { "9000001|usage|2027-01-15|90": at(2026, 12, 20, 9) };
    expect(planDeadlineNotifications([deadline("2027-01-15")], 15, sent, now).notifications[0].fireAt).toBe(at(2026, 12, 31, 9));
    expect(planDeadlineNotifications([], 90, sent, at(2027, 1, 20)).history).toEqual({});
  });

  it("n’envoie rien après l’échéance", () => {
    expect(planDeadlineNotifications([deadline("2026-12-28")], 30, {}, now).notifications).toEqual([]);
  });

  it("regroupe les produits de même échéance et respecte la limite iOS", () => {
    const grouped = planDeadlineNotifications(["1", "2", "3", "4", "5"].map((amm) => deadline("2027-05-31", amm)), 30, {}, now);
    expect(grouped.notifications).toHaveLength(1);
    expect(grouped.notifications[0].title).toContain("5 produits");
    expect(grouped.notifications[0].body).toContain("et 2 autres");
    const many = Array.from({ length: 80 }, (_, index) => deadline(new Date(Date.UTC(2028, 0, 1 + index)).toISOString().slice(0, 10)));
    const plan = planDeadlineNotifications(many, 30, {}, now);
    expect(plan.notifications).toHaveLength(MAX_SCHEDULED_NOTIFICATIONS);
    expect(Object.keys(plan.history)).toHaveLength(MAX_SCHEDULED_NOTIFICATIONS);
  });
});

describe("synchronisation avec le téléphone", () => {
  const products = [product("9000001")];
  const usages = { "9000001": [retired("2099-05-31")] };

  beforeEach(async () => {
    mocks.storage.clear();
    mocks.scheduled.clear();
    mocks.granted = true;
    mocks.storage.set("phytocheck_stock", JSON.stringify([item("9000001")]));
    mocks.storage.set("phytocheck_is_premium", "true");
    await saveNotificationSettings({ enabled: true, delayDays: 30 });
  });

  it("programme sans doublon puis suit le changement de délai", async () => {
    await Promise.all([syncDeadlineNotifications(products, usages), syncDeadlineNotifications(products, usages)]);
    expect([...mocks.scheduled.values()].map(({ date }) => date)).toEqual([at(2099, 5, 1, 9)]);
    await saveNotificationSettings({ enabled: true, delayDays: 15 });
    await syncDeadlineNotifications(products, usages);
    expect([...mocks.scheduled.values()].map(({ date }) => date)).toEqual([at(2099, 5, 16, 9)]);
  });

  it.each([
    ["disabled", () => saveNotificationSettings({ enabled: false, delayDays: 30 })],
    ["not_premium", async () => void mocks.storage.set("phytocheck_is_premium", "false")],
    ["permission_denied", async () => void (mocks.granted = false)],
  ])("annule tout si l’état est %s, sans toucher aux autres notifications", async (status, change) => {
    mocks.scheduled.set("autre", { date: 0, body: "" });
    await syncDeadlineNotifications(products, usages);
    expect(mocks.scheduled.size).toBe(2);
    await change();
    expect(await syncDeadlineNotifications(products, usages)).toEqual({ status });
    expect([...mocks.scheduled.keys()]).toEqual(["autre"]);
  });

  it("annule la notification quand le produit quitte le stock", async () => {
    await syncDeadlineNotifications(products, usages);
    mocks.storage.set("phytocheck_stock", "[]");
    await syncDeadlineNotifications(products, usages);
    expect(mocks.scheduled.size).toBe(0);
  });
});
