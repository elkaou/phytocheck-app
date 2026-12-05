import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const detail = source("app/product/[amm].tsx");
const modal = source("components/usages-modal.tsx");
const notice = source("components/usage-regulatory-notice.tsx");
const stock = source("app/(tabs)/stock.tsx");

// Tests de contrat source : la suite existante ne charge pas le runtime React Native.
describe("contrat UI des délais réglementaires", () => {
  it("garde les lignes de retrait et propose un accès distinct sans renommer la classification produit", () => {
    expect(detail).toContain("getUsagesForProduct(product, dynamicUsages)");
    expect(detail).not.toContain(".filter(isActiveProductUsage)");
    expect(detail).toContain('product?.classification === "retire"');
    expect(detail).toContain("Usages et délais de stock");
    expect(detail).toContain('setUsagesModalMode("stock")');
    expect(detail).toContain('isAuthorise && authorizedUsageCount > 0');
    expect(detail).toContain("getClassificationLabel(product.classification)");
    expect(detail).toContain("initialCulture={initialCulture}");
    expect(detail).toContain("product={product}");
  });

  it("sépare les lignes autorisées, retirées et inconnues, sans supprimer les retraits de la modale", () => {
    expect(modal).not.toContain("isActiveProductUsage");
    expect(modal).toContain('title: "Usages autorisés"');
    expect(modal).toContain('title: "Usages retirés — délais de stock"');
    expect(modal).toContain('title: "Usages à vérifier — statut ou délai non disponible"');
    expect(modal).toContain("visibleUsages.filter(matcher.matches)");
    expect(modal).toContain("onPress={() => setSelectedCible(null)}");
    expect(modal).toContain("onChangeText={setSearch}");
    expect(modal).toContain("<UsageRegulatoryNotice usage={item} today={today} product={product} />");
  });

  it("affiche trois dates, l’inclusivité, les tons réglementaires et une source officiellement renseignée", () => {
    expect(notice).toContain("formatRegulatoryDate(usage.date_retrait_usage)");
    expect(notice).toContain("formatRegulatoryDate(usage.date_fin_distribution)");
    expect(notice).toContain("formatRegulatoryDate(usage.date_fin_utilisation)");
    expect(notice).toContain("Fin d’utilisation (incluse)");
    expect(notice).toContain("Délai non disponible — vérifier la décision ANSES");
    expect(notice).toContain("styles.stockUsable");
    expect(notice).toContain("styles.expired");
    expect(notice).toContain("styles.unknown");
    expect(notice).toContain("Linking.openURL(sourceUrl)");
    expect(notice).toContain("{hasSource ? (");
  });

  it("préserve les badges Abeille et Serre interactifs dans les cartes et par ligne", () => {
    expect(modal).toContain('Alert.alert("Logo Abeille"');
    expect(modal).toContain("isClosedShelterOnlyUsage(item) ? <ClosedShelterBadge />");
    expect(stock).toContain("onPress={() => handleBeeBadgePress(beeWarningLevel)}");
    expect(stock).toContain("<ClosedShelterBadge />");
  });

  it("actualise fiche, modale et stock via le hook de date réglementaire", () => {
    for (const file of [detail, modal, stock]) expect(file).toContain("const today = useRegulatoryDate()");
    expect(modal).toContain("extraData={today}");
    expect(stock).toContain("}, [stock, productsByAmm, usages, today])");
  });

  it("mémorise les résumés une fois par AMM/date et conserve les cartes recyclées sans parsing catalogue", () => {
    expect(stock).toContain("const productsByAmm = useMemo(");
    expect(stock).toContain("const usageStockNoticesByAmm = useMemo(");
    expect(stock).toContain("if (processed.has(item.amm)) continue");
    expect(stock).toContain("Certains usages sur stock jusqu’au");
    expect(stock).toContain("— consulter les usages");
    const renderer = stock.slice(stock.indexOf("const renderStockItem = useCallback("), stock.indexOf("  return (\n    <ScreenContainer"));
    expect(renderer).toContain("usageStockNoticesByAmm.get(item.amm)");
    expect(renderer).not.toContain("summarizeUsageRegulatoryStatus(");
    expect(renderer).not.toContain("getUsagesForProduct(");
    expect(renderer).not.toContain("getUsagesForAmm(");
    expect(renderer).toContain("item.secondaryName");
    expect(renderer).toContain("getClassificationLabel(");
    expect(stock).toContain("<FlatList");
  });
});
