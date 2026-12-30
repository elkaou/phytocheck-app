import {
  classifyProductWithData,
  getProductByAMM,
  normalizeCommercialName,
  type ClassifiedProduct,
  type Product,
  type RiskPhrase,
} from "./product-service";
import type { StockUnit } from "./product-quantity-unit";
import type { StockItem } from "./store";

/** Une ligne lue dans le fichier, avant recherche dans E‑Phy. */
export interface ImportRow {
  name: string;
  secondaryName: string;
  amm: string;
  quantity: number;
  unit: string;
}

export interface ImportEntry {
  product: ClassifiedProduct;
  secondaryName?: string;
  quantity: number;
  unit: StockUnit;
  /** À relire : nom inconnu pour cette AMM, ou plusieurs lignes additionnées. */
  note?: string;
}

export interface ImportPack {
  label: string;
  detail: string;
  entries: ImportEntry[];
}

export interface ImportIgnored {
  label: string;
  reason: string;
}

export interface ImportPreview {
  entries: ImportEntry[];
  packs: ImportPack[];
  ignored: ImportIgnored[];
}

const MAX_ROWS = 5000;

const normalize = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Les logiciels français exportent encore souvent en Windows‑1252. */
const WINDOWS_1252 =
  "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

export function decodeText(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  try {
    // Échoue si les octets ne forment pas de l'UTF‑8 valide.
    return decodeURIComponent(binary.replace(/[%\u0080-\u00ff]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)).replace(
      /^\ufeff/,
      "",
    );
  } catch {
    return binary.replace(/[\u0080-\u009f]/g, (c) => WINDOWS_1252[c.charCodeAt(0) - 0x80]);
  }
}

export function parseCsv(text: string): string[][] {
  const firstLine = text.slice(0, text.search(/[\r\n]|$/));
  const count = (separator: string) => firstLine.split(separator).length;
  const separator = [";", "\t", ","].reduce((best, next) => (count(next) > count(best) ? next : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.some((value) => value.trim())) rows.push(row);
    row = [];
    cell = "";
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quoted) {
      if (character !== '"') cell += character;
      else if (text[index + 1] === '"') cell += text[++index];
      else quoted = false;
    } else if (character === '"' && !cell) quoted = true;
    else if (character === separator) {
      row.push(cell);
      cell = "";
    } else if (character === "\n" || character === "\r") endRow();
    else cell += character;
  }
  endRow();
  return rows;
}

export function parseQuantity(value: string): number {
  const compact = value.replace(/[\s\u00a0\u202f]/g, "");
  // Avec deux séparateurs, le dernier est celui des décimales.
  const decimal = compact.lastIndexOf(",") > compact.lastIndexOf(".") ? "," : ".";
  const plain = compact.split(decimal === "," ? "." : ",").join("").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(plain) ? Number(plain) : NaN;
}

const COLUMNS: Record<keyof ImportRow, RegExp> = {
  amm: /\bamm\b/,
  quantity: /^(quantite|qte|stock$)/,
  unit: /^unite/,
  secondaryName: /^nom secondaire/,
  name: /^(nom|produit|designation|libelle)/,
};

/** Retrouve les colonnes par leur titre ; null si ce n'est pas un inventaire. */
export function readRows(table: string[][]): ImportRow[] | null {
  for (let start = 0; start < Math.min(table.length, 20); start++) {
    const titles = table[start].map(normalize);
    const used = new Set<number>();
    const find = (key: keyof ImportRow) => {
      const index = titles.findIndex((title, position) => !used.has(position) && COLUMNS[key].test(title));
      if (index >= 0) used.add(index);
      return index;
    };
    const amm = find("amm");
    const quantity = find("quantity");
    const unit = find("unit");
    const secondaryName = find("secondaryName");
    const name = find("name");
    if (quantity < 0 || unit < 0 || (amm < 0 && name < 0)) continue;
    return table.slice(start + 1, start + 1 + MAX_ROWS).map((cells) => {
      const cell = (index: number) => (cells[index] ?? "").trim();
      return {
        name: cell(name),
        secondaryName: cell(secondaryName),
        amm: cell(amm),
        quantity: parseQuantity(cell(quantity)),
        unit: cell(unit),
      };
    });
  }
  return null;
}

const UNITS: Record<string, [StockUnit, number]> = {
  l: ["L", 1],
  litre: ["L", 1],
  litres: ["L", 1],
  hl: ["L", 100],
  cl: ["L", 0.01],
  ml: ["L", 0.001],
  kg: ["Kg", 1],
  kilo: ["Kg", 1],
  kilos: ["Kg", 1],
  g: ["Kg", 0.001],
  t: ["Kg", 1000],
};

const round = (value: number) => Math.round(value * 1e4) / 1e4;

/** Smag complète certains noms par une période, par exemple « (à partir du 01/06/2015) ». */
const cleanName = (name: string) => name.replace(/\s*\((à partir|jusqu|ancien)[^)]*\)/gi, "").trim();

/** « 200FF » et « 200 FF » désignent le même produit. */
const nameKey = (name: string) => normalizeCommercialName(name).replace(/[^A-Z0-9]/g, "");

const commercialNames = (product: Product) =>
  [product.nom, ...(product.nomsSecondaires || "").split(" | ")].filter(Boolean);

const format = (quantity: number, unit: StockUnit) => `${String(quantity).replace(".", ",")} ${unit}`;

export function buildImportPreview(
  rows: readonly ImportRow[],
  products: Product[],
  riskPhrases: Record<string, RiskPhrase[]>,
): ImportPreview {
  const entries = new Map<string, ImportEntry>();
  const packs: ImportPack[] = [];
  const ignored: ImportIgnored[] = [];
  let productsByName: Map<string, Product[]> | undefined;

  const findByName = (name: string) => {
    if (!productsByName) {
      productsByName = new Map();
      for (const product of products) {
        for (const key of new Set(commercialNames(product).map(nameKey))) {
          productsByName.set(key, [...(productsByName.get(key) ?? []), product]);
        }
      }
    }
    return productsByName.get(nameKey(name)) ?? [];
  };
  const matchName = (product: Product, name: string) =>
    commercialNames(product).find((known) => nameKey(known) === nameKey(name));
  const toEntry = (product: Product, name: string, quantity: number, unit: StockUnit): ImportEntry => {
    const known = matchName(product, name);
    return {
      product: classifyProductWithData(product, riskPhrases),
      secondaryName: known && known !== product.nom ? known : undefined,
      quantity: round(quantity),
      unit,
      note: name && !known ? `Nom dans le fichier : ${name}` : undefined,
    };
  };

  for (const row of rows) {
    const name = cleanName(row.secondaryName || row.name);
    const label = name || row.amm;
    if (!label) continue;
    const ignore = (reason: string) => ignored.push({ label, reason });
    if (!(row.quantity > 0)) {
      ignore(row.quantity === 0 ? "Quantité nulle" : "Quantité illisible");
      continue;
    }

    const amms = row.amm.split(/[,;/+]/).map((amm) => amm.replace(/\s/g, "")).filter(Boolean);
    if (amms.length > 1) {
      const parts = readPack(row.name, amms, products, matchName);
      if (!parts) {
        ignore("Pack à saisir à la main");
        continue;
      }
      const contents = parts.map((part) => toEntry(part.product, part.name, part.quantity * row.quantity, part.unit));
      packs.push({
        label: row.name,
        detail: `${String(row.quantity).replace(".", ",")} × pack = ${contents
          .map(
            (entry, index) =>
              `${format(entry.quantity, entry.unit)} de ${entry.secondaryName ?? entry.product.nom}${
                entry.note ? ` (${parts[index].name})` : ""
              }`,
          )
          .join(" + ")}`,
        entries: contents,
      });
      continue;
    }

    const unit = UNITS[normalize(row.unit)];
    if (!unit) {
      ignore(`Unité non reconnue${row.unit ? ` : ${row.unit}` : ""}`);
      continue;
    }
    let product: Product | undefined;
    if (amms.length === 1) {
      product = getProductByAMM(amms[0], undefined, products, riskPhrases) ?? undefined;
      if (!product) {
        ignore(`AMM ${amms[0]} absente d’E‑Phy`);
        continue;
      }
    } else {
      const matches = findByName(name);
      if (matches.length !== 1) {
        ignore(matches.length ? "Plusieurs produits portent ce nom" : "Sans numéro AMM, nom inconnu d’E‑Phy");
        continue;
      }
      product = matches[0];
    }
    const entry = toEntry(product, name, row.quantity * unit[1], unit[0]);
    if (amms.length === 0) entry.note = "Reconnu par son nom, sans numéro AMM";
    if (!addEntry(entries, entry)) ignore("Même AMM dans deux unités différentes");
  }
  return { entries: [...entries.values()], packs, ignored };
}

/** Une AMM n'a qu'une fiche dans le stock : ses lignes sont additionnées. */
function addEntry(entries: Map<string, ImportEntry>, entry: ImportEntry): boolean {
  const current = entries.get(entry.product.amm);
  if (!current) {
    entries.set(entry.product.amm, entry);
    return true;
  }
  if (current.unit !== entry.unit) return false;
  const nameOf = ({ secondaryName, product }: ImportEntry) => secondaryName ?? product.nom;
  entries.set(entry.product.amm, {
    ...current,
    quantity: round(current.quantity + entry.quantity),
    note:
      nameOf(current) === nameOf(entry)
        ? "Plusieurs lignes du fichier additionnées"
        : `Même AMM que ${nameOf(entry)} : quantités additionnées`,
  });
  return true;
}

/**
 * « PACK (2 l AZUELO + 1 l ZORVEC ENICADE) » : chaque AMM doit correspondre à un
 * contenu, sinon null. Un seul nom inconnu se déduit de l'AMM restante.
 */
function readPack(
  label: string,
  amms: string[],
  products: Product[],
  matchName: (product: Product, name: string) => string | undefined,
) {
  const content = /\((.+)\)/.exec(label)?.[1].split("+") ?? [];
  if (content.length !== amms.length) return null;
  const candidates = products.filter((product) => amms.includes(product.amm));
  const parts = content.map((text) => {
    const match = /^\s*([\d.,]+)\s*([a-z]+)\s+(.+?)\s*$/i.exec(text);
    const unit = match && UNITS[normalize(match[2])];
    const quantity = match ? parseQuantity(match[1]) : NaN;
    const product = match ? candidates.find((candidate) => matchName(candidate, match[3])) : undefined;
    return match && unit && quantity > 0
      ? { product, name: match[3], quantity: quantity * unit[1], unit: unit[0] }
      : null;
  });
  const remaining = candidates.filter((candidate) => !parts.some((part) => part?.product === candidate));
  const complete = parts.flatMap((part) => {
    const product = part?.product ?? (remaining.length === 1 ? remaining[0] : undefined);
    return part && product ? [{ ...part, product }] : [];
  });
  return complete.length === amms.length && new Set(complete.map((part) => part.product.amm)).size === amms.length
    ? complete
    : null;
}

export type ImportMode = "replace" | "add";

export interface ImportPlanLine extends ImportEntry {
  /** Quantité actuelle, ou null pour un nouveau produit. */
  current: number | null;
  result: number;
}

export interface ImportPlan {
  lines: ImportPlanLine[];
  ignored: ImportIgnored[];
  /** Nouveaux produits au-delà de la limite gratuite. */
  overLimit: number;
}

/** Calcule exactement ce qui sera enregistré, pour le montrer avant de valider. */
export function planImport(
  preview: ImportPreview,
  stock: readonly StockItem[],
  options: { mode: ImportMode; includePacks: boolean; stockLimit: number },
): ImportPlan {
  const merged = new Map(preview.entries.map((entry) => [entry.product.amm, entry]));
  const ignored = [...preview.ignored];
  for (const pack of options.includePacks ? preview.packs : []) {
    for (const entry of pack.entries) {
      if (!addEntry(merged, entry)) {
        ignored.push({ label: entry.secondaryName ?? entry.product.nom, reason: "Même AMM dans deux unités différentes" });
      }
    }
  }
  if (!options.includePacks) {
    ignored.push(...preview.packs.map(({ label }) => ({ label, reason: "Pack non importé" })));
  }

  const inStock = new Map(stock.map((item) => [item.amm, item]));
  const lines: ImportPlanLine[] = [];
  let room = Math.max(0, options.stockLimit - stock.length);
  let overLimit = 0;
  for (const entry of merged.values()) {
    const item = inStock.get(entry.product.amm);
    if (item && item.unite !== entry.unit) {
      ignored.push({
        label: entry.secondaryName ?? entry.product.nom,
        reason: `Déjà en stock en ${item.unite}, en ${entry.unit} dans le fichier`,
      });
      continue;
    }
    if (!item && room-- <= 0) {
      overLimit++;
      continue;
    }
    const current = item ? item.quantite || 0 : null;
    const result = options.mode === "add" ? round((current ?? 0) + entry.quantity) : entry.quantity;
    // Garder le nom déjà choisi par l'utilisateur.
    lines.push({ ...entry, secondaryName: item ? item.secondaryName : entry.secondaryName, current, result });
  }
  return { lines, ignored, overLimit };
}
