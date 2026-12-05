import { describe, expect, it } from "vitest";

import {
  getUsagesForAmm,
  getUsagesForProduct,
  isActiveProductUsage,
  isClosedShelterOnlyUsage,
} from "@/lib/product-usages";

describe("product-usages", () => {
  it("reprend les usages embarqués si le cache distant ne contient pas l'AMM", () => {
    const usages = getUsagesForAmm("2140040", {});

    expect(usages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          culture: "Crucifères oléagineuses",
          etat: "Retrait",
        }),
        expect.objectContaining({
          culture: "Pomme de terre",
          etat: "Retrait",
        }),
      ]),
    );
  });

  it("permet de résoudre les usages de BORAVI depuis un produit distant", () => {
    const usages = getUsagesForProduct(
      {
        amm: "2140040",
        referenceAmm: undefined,
      },
      {},
    );

    expect(
      usages.some((usage) => usage.culture === "Crucifères oléagineuses"),
    ).toBe(true);
  });

  it("complète un cache legacy de FOSBURI avec ses délais embarqués", () => {
    const usages = getUsagesForProduct(
      { amm: "2080145", referenceAmm: undefined },
      {
        "2080145": [
          {
            culture: "Blé",
            application: "Désherbage",
            etat: "Retrait",
            usage_id: "15105912",
          },
          {
            culture: "Orge",
            application: "Désherbage",
            etat: "Retrait",
            usage_id: "15105913",
          },
        ],
      },
    );

    expect(usages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          culture: "Blé",
          date_fin_distribution: "2026-06-10",
          date_fin_utilisation: "2026-12-10",
          regulatory_dates_known: true,
        }),
        expect.objectContaining({
          culture: "Orge",
          date_fin_distribution: "2026-06-10",
          date_fin_utilisation: "2026-12-10",
          regulatory_dates_known: true,
        }),
      ]),
    );
  });

  it("détecte uniquement la restriction sous abri fermé", () => {
    expect(
      isClosedShelterOnlyUsage({
        culture: "Tomate - Aubergine",
        condition: "Uniquement sur cultures hors sol sous abri fermé.",
      }),
    ).toBe(true);
    expect(
      isClosedShelterOnlyUsage({
        culture: "Fraisier",
        condition: "Également autorisé sous abri.",
      }),
    ).toBe(false);
  });

  it("ne considère pas un usage retiré comme un usage autorisé", () => {
    expect(
      isActiveProductUsage({ culture: "Laitue", etat: "Retrait" }),
    ).toBe(false);
    expect(
      isActiveProductUsage({ culture: "Laitue", etat: "Autorisé" }),
    ).toBe(true);
  });
});
