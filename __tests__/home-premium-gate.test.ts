import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(__dirname, "../app/(tabs)/index.tsx"), "utf8");

describe("verrou Premium du scanner depuis l’accueil", () => {
  it("affiche la recherche manuelle avant les fonctions Premium", () => {
    const manualSearchPosition = source.indexOf("{/* Manual search button */}");
    const scannerPosition = source.indexOf("{/* Scanner button */}");
    const multiplePosition = source.indexOf("{/* Multi-product stock scan button */}");

    expect(manualSearchPosition).toBeGreaterThan(-1);
    expect(manualSearchPosition).toBeLessThan(scannerPosition);
    expect(manualSearchPosition).toBeLessThan(multiplePosition);
  });

  it("utilise le statut Premium avant d’ouvrir le scanner", () => {
    expect(source).toContain('const { isPremium } = useApp();');
    expect(source).toContain("const handlePremiumFeaturePress = (feature: PremiumPrompt) => {");
    expect(source).toContain('if (isPremium) {');
    expect(source).toContain('feature === "scanner" ? "/scan" : "/inventory-scan"');
  });

  it("présente une modale Premium et un badge verrouillé aux utilisateurs gratuits", () => {
    expect(source).toContain("function PremiumUpgradeModal(");
    expect(source).toContain("<Modal visible={visible} transparent animationType=\"fade\"");
    expect(source).toContain("Passez à PhytoCheck Premium");
    expect(source).toContain("Découvrir Premium");
    expect(source).toContain("monthlyPrice");
    expect(source).toContain("yearlyPrice");
    expect(source).toContain('name="lock.fill"');
    expect(source).toContain("PREMIUM");
    expect(source).toContain('router.push("/premium" as any)');
  });

  it("protège aussi l’ajout multiple depuis l’accueil", () => {
    expect(source).toContain('handlePremiumFeaturePress("multiple")');
    expect(source).toContain('feature === "scanner" ? "/scan" : "/inventory-scan"');
    expect(source).toContain("Reconnaissance photo et ajout multiple");
  });
});
