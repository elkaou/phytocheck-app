import { performance } from "node:perf_hooks";
import fs from "node:fs";
import products from "../assets/data/products.json";
import risks from "../assets/data/risk-phrases.json";
import usages from "../assets/data/usages.json";
import { createCultureSearchIndex, type CultureProductType } from "../lib/culture-search";
import type { Product, RiskPhrase } from "../lib/product-service";
import type { ProductUsage } from "../lib/data-context";

// Exécuter avec pnpm exec tsx scripts/benchmark-usage-regulatory.ts [sortie.json].
// Mesures Node du calcul local, pas une mesure du rendu Android/iOS ni du réseau.
const started = performance.now();
const index = createCultureSearchIndex(products as Product[], risks as Record<string, RiskPhrase[]>, usages as Record<string, ProductUsage[]>);
const indexMs = performance.now() - started;
const queries: [string, CultureProductType][] = [
  ["Fraisier", "Herbicide"], ["Blé", "Herbicide"], ["Crucifères oléagineuses", "Insecticide"],
];
const percentile = (times: number[], percentile: number) => {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * percentile))];
};
const output = {
  environment: "Node / sandbox — ne remplace pas le test sur téléphone",
  indexMs,
  usagesBytes: fs.statSync("assets/data/usages.json").size,
  usageRows: Object.values(usages).reduce((total, rows) => total + rows.length, 0),
  queries: queries.map(([culture, type]) => {
    const result = { culture, type, modes: [] as object[] };
    for (const mode of ["authorized", "all"] as const) {
      const coldTimes: number[] = [];
      let count = 0;
      // Espaces distincts : même culture normalisée mais sans réutiliser la clé de recherche.
      for (let n = 0; n < 15; n++) {
        const start = performance.now();
        const found = index.search(culture + " ".repeat(n + 1), type, { mode, today: "2026-12-02" });
        coldTimes.push(performance.now() - start);
        count = found.products.length;
      }
      index.search(culture, type, { mode, today: "2026-12-02" });
      const warmTimes: number[] = [];
      for (let n = 0; n < 30; n++) {
        const start = performance.now();
        index.search(culture, type, { mode, today: "2026-12-02" });
        warmTimes.push(performance.now() - start);
      }
      result.modes.push({ mode, count, uncachedMedianMs: percentile(coldTimes, 0.5),
        uncachedP95Ms: percentile(coldTimes, 0.95), cachedMedianMs: percentile(warmTimes, 0.5) });
    }
    return result;
  }),
};
console.log(JSON.stringify(output, null, 2));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(output, null, 2) + "\n");
