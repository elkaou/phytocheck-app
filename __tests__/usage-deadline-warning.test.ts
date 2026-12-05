import { describe, expect, it } from "vitest";
import type { ProductUsage } from "@/lib/data-context";
import { getUpcomingUsageDeadlineWarning as warning } from "@/lib/usage-regulatory";

const today = "2026-12-02";
const retired = { amm: "test", etat: "RETIRE", dateRetrait: "01/09/2026" };
function grace(end: string, overrides: Partial<ProductUsage> = {}): ProductUsage {
  return {
    culture: "Blé", etat: "Retrait", regulatory_dates_known: true,
    date_retrait_usage: "2026-09-01", date_fin_distribution: "2026-11-01",
    date_fin_utilisation: end, ...overrides,
  };
}

describe("alerte de fin d'utilisation dans moins d'un an", () => {
  it("ne surcharge ni un produit sans date ni un usage autorisé ordinaire", () => {
    expect(warning([], today)).toBeUndefined();
    expect(warning([{ culture: "Blé", etat: "Autorisation" }], today)).toBeUndefined();
  });
  it("affiche une date connue proche sans réautoriser le produit", () => {
    const result = warning([grace("2026-12-10")], today, retired);
    expect(result?.date).toBe("2026-12-10");
    expect(result?.label).toContain("10/12/2026");
    expect(result?.label).toContain("certains usages");
    expect(result?.label).not.toContain("autorisé");
  });
  it("inclut le jour de fin d'utilisation", () => {
    expect(warning([grace(today)], today, retired)).toBeDefined();
  });
  it("n'affiche pas l'alerte pour une échéance déjà passée", () => {
    expect(warning([grace("2026-12-01")], today, retired)).toBeUndefined();
  });
  it("exclut exactement un an et une date plus éloignée", () => {
    expect(warning([grace("2027-12-02")], today, retired)).toBeUndefined();
    expect(warning([grace("2027-12-03")], today, retired)).toBeUndefined();
    expect(warning([grace("2027-12-01")], today, retired)?.date).toBe("2027-12-01");
  });
  it("choisit la première échéance valide et non la dernière", () => {
    expect(warning([grace("2027-06-30"), grace("2026-12-10"), grace("2026-12-01")], today, retired)?.date)
      .toBe("2026-12-10");
  });
  it("reste silencieuse pour un délai invalide ou contradictoire", () => {
    expect(warning([grace("2026-02-30")], today, retired)).toBeUndefined();
    expect(warning([grace("2026-12-10", { date_fin_distribution: "2027-01-01" })], today, retired))
      .toBeUndefined();
    expect(warning([grace("2026-12-10", { regulatory_dates_known: false })], today, retired))
      .toBeUndefined();
    expect(warning([grace("2026-12-10", { etat: "Inconnu" })], today, retired)).toBeUndefined();
  });
  it("n'hérite pas la grâce d'une AMM de référence pour un PCP retiré", () => {
    expect(warning([grace("2026-12-10")], today, { ...retired, referenceAmm: "reference" }))
      .toBeUndefined();
  });
  it("accepte les dates françaises normalisées", () => {
    expect(warning([grace("10/12/2026")], "02/12/2026", retired)?.date).toBe("2026-12-10");
  });
  it("peut signaler la fin connue d'un usage encore autorisé", () => {
    expect(warning([grace("2027-06-30", { etat: "Autorisation", date_retrait_usage: undefined })], today)?.date)
      .toBe("2027-06-30");
  });
  it("applique un anniversaire calendaire avec le 29 février", () => {
    const row = (end: string) => grace(end, { etat: "Autorisation", date_retrait_usage: undefined, date_fin_distribution: undefined });
    expect(warning([row("2025-02-27")], "2024-02-29")).toBeDefined();
    expect(warning([row("2025-02-28")], "2024-02-29")).toBeUndefined();
    expect(warning([row("2024-02-29")], "2023-03-01")).toBeDefined();
    expect(warning([row("2024-03-01")], "2023-03-01")).toBeUndefined();
  });
  it("n'affiche rien avec une date de référence impossible", () => {
    expect(warning([grace("2026-12-10")], "2026-02-30", retired)).toBeUndefined();
  });
});
