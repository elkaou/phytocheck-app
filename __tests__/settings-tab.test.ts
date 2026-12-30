import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { describeFarmCultures, describeNotifications, describeSubscription } from "../lib/settings-summary";

const root = resolve(__dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("onglet Réglages", () => {
  it("remplace les onglets Premium et À propos", () => {
    const names = [...read("app/(tabs)/_layout.tsx").matchAll(/name="([a-z]+)"\n\s+options/g)].map((m) => m[1]);
    expect(names).toEqual(["index", "search", "stock", "settings"]);
    expect(existsSync(resolve(root, "app/(tabs)/premium.tsx"))).toBe(false);
    expect(existsSync(resolve(root, "app/(tabs)/about.tsx"))).toBe(false);
  });

  it("mène à une page existante pour chaque ligne", () => {
    const targets = [...read("app/(tabs)/settings.tsx").matchAll(/(?:href="|push\(")\/([a-z-]+)"/g)].map((m) => m[1]);
    expect(new Set(targets)).toEqual(
      new Set(["premium", "farm-cultures", "deadline-notifications", "about", "shared-stock", "import-stock", "privacy-policy", "terms-of-service"]),
    );
    for (const target of targets) expect(existsSync(resolve(root, `app/${target}.tsx`)), target).toBe(true);
  });

  it("propose un retour sur les pages sorties des onglets", () => {
    expect(read("app/about.tsx")).toContain("<BackButton />");
    // Vue abonné et vue gratuite.
    expect(read("app/premium.tsx").match(/<BackButton \/>/g)).toHaveLength(2);
  });
});

describe("résumés des réglages", () => {
  it("résume les cultures", () => {
    expect(describeFarmCultures([])).toBe("Quelles cultures pratiquez-vous ?");
    expect(describeFarmCultures(["Blé", "Colza", "Orge"])).toBe("Blé, Colza, Orge");
    expect(describeFarmCultures(["Blé", "Colza", "Maïs", "Orge"])).toBe("Blé, Colza, Maïs et 1 autre");
    expect(describeFarmCultures(["Blé", "Colza", "Maïs", "Orge", "Vigne"])).toBe("Blé, Colza, Maïs et 2 autres");
  });

  it("n’annonce un délai que s’il est réellement actif", () => {
    expect(describeNotifications(true, { enabled: true, delayDays: 90 })).toBe("90 jours avant");
    expect(describeNotifications(true, { enabled: false, delayDays: 90 })).toBe("Désactivées");
    expect(describeNotifications(false, { enabled: true, delayDays: 90 })).toBe("Choisir quand être prévenu");
  });

  it("n’invente pas le type d’abonnement", () => {
    expect(describeSubscription("monthly")).toBe("Abonnement mensuel");
    expect(describeSubscription("yearly")).toBe("Abonnement annuel");
    expect(describeSubscription(null)).toBe("Voir mon abonnement");
  });
});
