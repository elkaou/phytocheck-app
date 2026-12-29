import React, {
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo,
} from "react";
import {
  ScrollView,
  Text,
  View,
  TextInput,
  Pressable,
  StyleSheet,
  Alert,
  ActivityIndicator,
  Keyboard,
  Platform,
} from "react-native";
import { useRouter, useLocalSearchParams, useFocusEffect } from "expo-router";
import { ScreenContainer } from "@/components/screen-container";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { ClosedShelterBadge } from "@/components/closed-shelter-icon";
import {
  searchProducts,
  searchBySubstance,
  ClassifiedProduct,
  StockNameRecord,
  getClassificationLabel,
  getClassificationColor,
  getClassificationBgColor,
  sortProductsWithStockItemsFirst,
  isProductNameInStock,
  moveStockItemsFirst,
} from "@/lib/product-service";
import { useApp } from "@/lib/app-context";
import { useData, type ProductUsage } from "@/lib/data-context";
import {
  getCultureSuggestions,
  type CultureSuggestion,
} from "@/lib/culture-aliases";
import { createCultureSearchIndex, type CultureSearchResult } from "@/lib/culture-search";
import { useRegulatoryDate } from "@/lib/use-regulatory-date";
import {
  getUpcomingUsageDeadlineWarning,
  getUsageRegulatoryStatus,
  isUsageStockUsable,
} from "@/lib/usage-regulatory";
import {
  getBeeWarningForAmm,
  getBeeWarningForProduct,
  getBeeWarningLabel,
  type BeeWarningLevel,
} from "@/lib/bee-restrictions";
import { createDeferredCultureSearchIndex } from "@/lib/deferred-culture-search";
import { prepareCultureFilterInteraction } from "@/lib/culture-filter-interaction";
import { getCultureSearchLoadingDescription } from "@/lib/culture-search-loading";
import {
  formatEmergencyAuthorizationDate,
  getEmergencyAuthorizationsForCulture,
  searchEmergencyAuthorizations,
} from "@/lib/emergency-authorizations";
import { formatStockQuantity } from "@/lib/quantity";
import {
  getUsagesForProduct,
  isClosedShelterOnlyUsage,
} from "@/lib/product-usages";

// Filtres de type disponibles pour la recherche par culture
const TYPE_FILTERS = [
  "Tous",
  "Herbicide",
  "Fongicide",
  "Insecticide",
  "Acaricide",
] as const;
type TypeFilter = (typeof TYPE_FILTERS)[number];
// Vingt cartes couvrent largement le premier écran et évitent à Android de
// créer cinquante vues détaillées avant d'afficher les résultats. Les suivants
// restent disponibles immédiatement avec « Afficher les produits suivants ».
const CULTURE_RESULT_PAGE_SIZE = 20;

// Comparateur réutilisé : ni le statut réglementaire ni le stock ne changent
// la place d'un nom commercial dans une recherche par matière active.
const substanceNameCollator = new Intl.Collator("fr", { sensitivity: "base" });

/**
 * Une même AMM peut être indexée avec son nom principal et plusieurs noms
 * commerciaux secondaires. Pour une recherche par culture, une seule carte
 * suffit : elle doit représenter le produit principal.
 */
function deduplicateCultureResultsByAmm(
  products: readonly ClassifiedProduct[],
  stock: readonly StockNameRecord[],
): ClassifiedProduct[] {
  const byAmm = new Map<string, ClassifiedProduct>();
  for (const product of products) {
    const existing = byAmm.get(product.amm);
    const productIsInStock = isProductNameInStock(product, stock);
    const existingIsInStock = existing
      ? isProductNameInStock(existing, stock)
      : false;
    if (
      !existing ||
      (productIsInStock && !existingIsInStock) ||
      (!productIsInStock && !existingIsInStock &&
        existing.matchedName && !product.matchedName)
    ) {
      byAmm.set(product.amm, product);
    }
  }
  return Array.from(byAmm.values());
}

/**
 * Une recherche par nom peut également retourner le nom principal et plusieurs
 * noms secondaires d'une même AMM. L'AMM reste l'unité réglementaire affichée
 * dans les résultats : une seule carte est donc conservée, en privilégiant le
 * nom principal lorsqu'il fait partie des correspondances.
 */
function deduplicateResultsByAmm(
  products: readonly ClassifiedProduct[],
): ClassifiedProduct[] {
  const byAmm = new Map<string, ClassifiedProduct>();
  for (const product of products) {
    const existing = byAmm.get(product.amm);
    if (!existing || (existing.matchedName && !product.matchedName)) {
      byAmm.set(product.amm, product);
    }
  }
  return Array.from(byAmm.values());
}

export type SearchRegulatorySection = "authorized" | "stockUsable" | "historical";

export interface SearchRegulatorySections {
  authorized: ClassifiedProduct[];
  stockUsable: ClassifiedProduct[];
  historical: ClassifiedProduct[];
  usagesBySection: Record<SearchRegulatorySection, ReadonlyMap<string, readonly ProductUsage[]>>;
}

/** La cible est appliquée aux lignes AVANT le classement et le repli sur les stocks. */
export function getSearchRegulatorySections(
  products: readonly ClassifiedProduct[],
  matchedUsagesByAmm: ReadonlyMap<string, readonly ProductUsage[]>,
  today: string,
  selectedCible: string | null = null,
): SearchRegulatorySections {
  const sections: SearchRegulatorySections = {
    authorized: [], stockUsable: [], historical: [],
    usagesBySection: {
      authorized: new Map(), stockUsable: new Map(), historical: new Map(),
    },
  };
  const rowsBySection = sections.usagesBySection as Record<
    SearchRegulatorySection, Map<string, readonly ProductUsage[]>
  >;
  for (const product of products) {
    const matchedRows = matchedUsagesByAmm.get(product.amm) ?? [];
    const selectedRows = selectedCible
      ? matchedRows.filter((usage) => usage.cible?.trim() === selectedCible)
      : matchedRows;
    if (selectedCible && selectedRows.length === 0) continue;
    const rows: Record<SearchRegulatorySection, ProductUsage[]> = {
      authorized: [], stockUsable: [], historical: [],
    };
    for (const usage of selectedRows) {
      const status = getUsageRegulatoryStatus(usage, today, product);
      const section: SearchRegulatorySection = status === "authorized"
        ? "authorized" : isUsageStockUsable(status) ? "stockUsable" : "historical";
      rows[section].push(usage);
    }
    for (const section of ["authorized", "stockUsable", "historical"] as const) {
      // Sans lignes, aucun bandeau ne peut affirmer qu'un usage est autorisé.
      if (rows[section].length > 0 || (section === "historical" && selectedRows.length === 0)) {
        sections[section].push(product);
        rowsBySection[section].set(product.amm, rows[section]);
      }
    }
  }
  return sections;
}

/** Fusion des catégories, une carte par AMM et nom visible : stock en tête, puis alphabétique. */
export function getAlphabeticalSubstanceResults(
  sections: Pick<SearchRegulatorySections, "authorized" | "stockUsable" | "historical">,
  includeHistory: boolean,
  stock: readonly StockNameRecord[],
): { item: ClassifiedProduct; section: SearchRegulatorySection }[] {
  const byCommercialName = new Map<string, {
    item: ClassifiedProduct; section: SearchRegulatorySection;
  }>();
  for (const section of ["authorized", "stockUsable", "historical"] as const) {
    if (section === "historical" && !includeHistory) continue;
    for (const item of sections[section]) {
      const key = JSON.stringify([item.amm, item.matchedName || item.nom]);
      // Une AMM à usages mixtes ne doit pas dupliquer chaque nom commercial.
      if (!byCommercialName.has(key)) byCommercialName.set(key, { item, section });
    }
  }
  const alphabetical = Array.from(byCommercialName.values()).sort((left, right) =>
    substanceNameCollator.compare(
      left.item.matchedName || left.item.nom,
      right.item.matchedName || right.item.nom,
    ) || substanceNameCollator.compare(left.item.amm, right.item.amm),
  );
  return moveStockItemsFirst(alphabetical, stock, ({ item }) => item);
}

export function getSearchRegulatoryVisibility(
  searchType: "name" | "substance" | "culture",
  authorizedCount: number,
  stockRequested: boolean,
  historyRequested: boolean,
) {
  const stockFallback = searchType === "culture" && authorizedCount === 0;
  return {
    stockFallback,
    showStockUsable: searchType !== "culture" || stockFallback || stockRequested,
    showHistorical: historyRequested,
  };
}

/** Une alerte seulement si une échéance connue arrive dans moins d'un an. */
export function getSearchRegulatorySummaryLabel(
  rows: readonly ProductUsage[],
  today: string,
  product: ClassifiedProduct,
): string {
  return getUpcomingUsageDeadlineWarning(rows, today, product)?.label ?? "";
}

export default function SearchScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string; q?: string }>();
  const {
    remainingSearches,
    isPremium,
    performSearch,
    resetDevelopmentSearchCount,
    stock,
  } = useApp();
  const {
    products: dynamicProducts,
    riskPhrases: dynamicRiskPhrases,
    usages,
    emergencyAuthorizations,
  } = useData();
  const today = useRegulatoryDate();

  // --- États recherche par nom/AMM ---
  const [query, setQuery] = useState(params.q || "");
  const [substanceQuery, setSubstanceQuery] = useState("");
  const [autoSearchDone, setAutoSearchDone] = useState(false);
  const [results, setResults] = useState<ClassifiedProduct[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchType, setSearchType] = useState<
    "name" | "substance" | "culture"
  >("name");
  // Les délais expirés ou inconnus ne s'affichent qu'à la demande explicite.
  const [showHistoricalResults, setShowHistoricalResults] = useState(false);
  const [showCultureStockUsable, setShowCultureStockUsable] = useState(false);
  const [isSearching, setIsSearching] = useState(false);

  const handleBeeBadgePress = useCallback((level: BeeWarningLevel) => {
    Alert.alert(
      "Logo Abeille",
      `${getBeeWarningLabel(level)}. Consultez toujours l’étiquette et les conditions d’emploi officielles avant toute utilisation.`,
      [{ text: "Fermer", style: "cancel" }],
    );
  }, []);

  // --- États recherche par culture ---
  const [cultureQuery, setCultureQuery] = useState("");
  const [selectedTypeFilter, setSelectedTypeFilter] =
    useState<TypeFilter>("Tous");
  const [showCultureSuggestions, setShowCultureSuggestions] = useState(false);
  // Filtre par cible/maladie dans les résultats culture
  const [selectedCible, setSelectedCible] = useState<string | null>(null);
  const [cultureCiblesByAmm, setCultureCiblesByAmm] = useState<
    ReadonlyMap<string, readonly string[]>
  >(new Map());
  const [cultureBeeRestrictedAmms, setCultureBeeRestrictedAmms] = useState<
    ReadonlySet<string>
  >(new Set());
  const [cultureBeeWarningsByAmm, setCultureBeeWarningsByAmm] = useState<
    ReadonlyMap<string, BeeWarningLevel>
  >(new Map());
  const [cultureRegulatoryResult, setCultureRegulatoryResult] = useState<CultureSearchResult | null>(null);
  const [visibleCultureResultCount, setVisibleCultureResultCount] = useState(
    CULTURE_RESULT_PAGE_SIZE,
  );
  const [developmentCounterReset, setDevelopmentCounterReset] = useState(false);

  const isDevelopmentPreview =
    Platform.OS === "web" && process.env.NODE_ENV !== "production";

  const showPremiumRequired = useCallback(
    (feature: string) => {
      Alert.alert(
        "Fonction Premium",
        `${feature} est disponible avec l’offre Premium. La recherche par produit ou numéro AMM reste accessible gratuitement.`,
        [
          { text: "Plus tard", style: "cancel" },
          { text: "Voir Premium", onPress: () => router.push("/premium") },
        ],
      );
    },
    [router],
  );

  const scrollViewRef = useRef<ScrollView>(null);
  const resultsRef = useRef<View>(null);
  const filtersRef = useRef<View>(null);
  const isNavigatingToProduct = useRef(false);
  const savedScrollY = useRef(0);
  const cultureSearchRequestId = useRef(0);
  const completedCultureSearch = useRef<{
    name: string; type: TypeFilter; index: typeof deferredCultureSearchIndex; today: string;
  } | null>(null);
  const regulatoryDateRef = useRef(today);
  regulatoryDateRef.current = today;

  // La recherche manuelle n'a pas besoin des usages E‑Phy. L'index coûteux
  // est donc construit seulement au premier besoin de la recherche par culture.
  const deferredCultureSearchIndex = useMemo(
    () =>
      createDeferredCultureSearchIndex(() =>
        createCultureSearchIndex(dynamicProducts, dynamicRiskPhrases, usages),
      ),
    [dynamicProducts, dynamicRiskPhrases, usages],
  );

  const prepareCultureSearch = useCallback(async () => {
    const index = await deferredCultureSearchIndex.prepare();
    setAllCultures(Array.from(index.cultures));
    return index;
  }, [deferredCultureSearchIndex]);

  // Les suggestions n'ont besoin que des libellés de culture présents dans les
  // usages. Les construire séparément évite d'attendre l'index complet
  // (produits + risques + usages), beaucoup plus coûteux, dès la première
  // lettre saisie.
  const usageCultureNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const productUsages of Object.values(usages)) {
      for (const usage of productUsages) {
        const culture = usage.culture?.trim();
        if (!culture) continue;
        const key = culture
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "");
        if (!names.has(key)) names.set(key, culture);
      }
    }
    return Array.from(names.values()).sort((a, b) => a.localeCompare(b, "fr"));
  }, [usages]);

  // --- Cibles disponibles pour les résultats culture actuels ---
  const availableCibles = useMemo(() => {
    if (searchType !== "culture" || results.length === 0) return [];
    const cibles = new Set<string>();
    results.forEach((product) => {
      cultureCiblesByAmm
        .get(product.amm)
        ?.forEach((cible) => cibles.add(cible));
    });
    return Array.from(cibles).sort((a, b) => a.localeCompare(b, "fr"));
  }, [searchType, results, cultureCiblesByAmm]);

  const stockByAmm = useMemo(
    () => new Map(stock.map((item) => [item.amm, item] as const)),
    [stock],
  );
  const stockedAmms = useMemo(() => new Set(stockByAmm.keys()), [stockByAmm]);

  // Accès direct AMM → usages pour les seuls résultats manuels.
  const manualUsagesByAmm = useMemo(() => {
    const rows = new Map<string, readonly ProductUsage[]>();
    if (searchType !== "culture") {
      for (const product of results) {
        if (!rows.has(product.amm)) rows.set(product.amm, getUsagesForProduct(product, usages));
      }
    }
    return rows;
  }, [results, searchType, usages]);

  const regulatorySections = useMemo(() => getSearchRegulatorySections(
    results,
    searchType === "culture"
      ? cultureRegulatoryResult?.matchedUsagesByAmm ?? new Map()
      : manualUsagesByAmm,
    today,
    searchType === "culture" ? selectedCible : null,
  ), [results, searchType, cultureRegulatoryResult, manualUsagesByAmm, today, selectedCible]);

  const sortedRegulatorySections = useMemo(() => {
    const sort = (products: ClassifiedProduct[]) => searchType === "substance"
      ? products : sortProductsWithStockItemsFirst(
      searchType === "culture" ? deduplicateCultureResultsByAmm(products, stock)
        : searchType === "name" ? deduplicateResultsByAmm(products) : products,
      stock,
    );
    return {
      authorized: sort(regulatorySections.authorized),
      stockUsable: sort(regulatorySections.stockUsable),
      historical: sort(regulatorySections.historical),
    };
  }, [regulatorySections, searchType, stock]);

  const regulatoryVisibility = getSearchRegulatoryVisibility(
    searchType, sortedRegulatorySections.authorized.length,
    showCultureStockUsable, showHistoricalResults,
  );
  const cultureStockFallback = regulatoryVisibility.stockFallback;
  const showStockUsableSection = regulatoryVisibility.showStockUsable;
  useEffect(() => {
    // Une fois dévoilés (même par repli), les stocks restent visibles jusqu'à une nouvelle recherche.
    if (!isSearching && hasSearched && cultureStockFallback && sortedRegulatorySections.stockUsable.length > 0) {
      setShowCultureStockUsable(true);
    }
  }, [isSearching, hasSearched, cultureStockFallback, sortedRegulatorySections.stockUsable.length]);
  const displayedSections = useMemo(() => ([
    { key: "authorized" as const, title: "Usages autorisés", products: sortedRegulatorySections.authorized },
    ...(showStockUsableSection ? [{ key: "stockUsable" as const, title: "Produits retirés — stocks encore utilisables", products: sortedRegulatorySections.stockUsable }] : []),
    ...(regulatoryVisibility.showHistorical ? [{ key: "historical" as const, title: "Usages retirés — délais expirés ou non disponibles", products: sortedRegulatorySections.historical }] : []),
  ]), [sortedRegulatorySections, showStockUsableSection, regulatoryVisibility.showHistorical]);
  const alphabeticalSubstanceResults = useMemo(
    () => searchType === "substance"
      ? getAlphabeticalSubstanceResults(sortedRegulatorySections, regulatoryVisibility.showHistorical, stock)
      : [],
    [searchType, sortedRegulatorySections, regulatoryVisibility.showHistorical, stock],
  );
  const displayedResultCount = searchType === "substance"
    ? alphabeticalSubstanceResults.length
    : displayedSections.reduce((count, section) => count + section.products.length, 0);

  // Les avertissements et libellés sont mémoïsés par résultat/section, pas par catalogue.
  const resultMetadata = useMemo(() => {
    const metadata = new Map<string, {
      label: string; beeWarningLevel?: BeeWarningLevel; hasClosedShelterOnlyUsage: boolean;
    }>();
    for (const section of ["authorized", "stockUsable", "historical"] as const) {
      for (const product of sortedRegulatorySections[section]) {
        const key = `${section}:${product.amm}`;
        if (metadata.has(key)) continue;
        const rows = searchType === "culture"
          ? regulatorySections.usagesBySection[section].get(product.amm) ?? []
          : manualUsagesByAmm.get(product.amm) ?? [];
        const beeWarningLevel = searchType === "culture"
          ? cultureBeeWarningsByAmm.get(product.amm) ?? getBeeWarningForAmm(product.amm)
          : getBeeWarningForProduct(product, usages) ?? getBeeWarningForAmm(product.amm);
        metadata.set(key, {
          label: getSearchRegulatorySummaryLabel(rows, today, product),
          beeWarningLevel,
          hasClosedShelterOnlyUsage: rows.some(isClosedShelterOnlyUsage),
        });
      }
    }
    return metadata;
  }, [sortedRegulatorySections, regulatorySections, searchType, manualUsagesByAmm, cultureBeeWarningsByAmm, usages, today]);

  // Les suggestions restent vides jusqu'à l'activation volontaire de la recherche culture.
  const [allCultures, setAllCultures] = useState<string[]>([]);

  useEffect(() => {
    setAllCultures([]);
  }, [deferredCultureSearchIndex]);

  // --- Suggestions de cultures filtrées par la saisie ---
  const cultureSuggestions = useMemo<CultureSuggestion[]>(() => {
    return getCultureSuggestions(
      cultureQuery,
      allCultures.length > 0 ? allCultures : usageCultureNames,
      10,
    );
  }, [cultureQuery, allCultures, usageCultureNames]);

  // Les décisions Article 53 restent séparées des homologations E‑Phy : elles
  // sont limitées dans le temps et dans le périmètre de chaque décision.
  const emergencyCultureResults = useMemo(() => {
    if (searchType !== "culture" || !hasSearched || !cultureQuery.trim())
      return [];
    return getEmergencyAuthorizationsForCulture(
      emergencyAuthorizations,
      cultureQuery.trim(),
      selectedTypeFilter,
    );
  }, [
    searchType,
    hasSearched,
    cultureQuery,
    selectedTypeFilter,
    emergencyAuthorizations,
  ]);

  // Une recherche manuelle doit couvrir à la fois E‑Phy et les décisions
  // Article 53 actives : certaines AMM temporaires, comme AVADEX FACTOR,
  // ne sont pas encore disponibles dans le catalogue E‑Phy.
  const emergencyNameResults = useMemo(() => {
    if (searchType !== "name" || !hasSearched || !query.trim()) return [];
    return searchEmergencyAuthorizations(emergencyAuthorizations, query.trim());
  }, [searchType, hasSearched, query, emergencyAuthorizations]);

  const emergencyResults =
    searchType === "culture"
      ? emergencyCultureResults
      : searchType === "name"
        ? emergencyNameResults
        : [];

  const sortedEmergencyResults = useMemo(
    () =>
      [...emergencyResults].sort((a, b) => {
        const inStockDifference =
          Number(stockedAmms.has(b.amm)) - Number(stockedAmms.has(a.amm));
        if (inStockDifference !== 0) return inStockDifference;
        return a.productName.localeCompare(b.productName, "fr", {
          sensitivity: "base",
        });
      }),
    [emergencyResults, stockedAmms],
  );

  // --- Recherche par culture ---
  const searchByCulture = useCallback(
    (cultureName: string, typeFilter: TypeFilter) => {
      setIsSearching(true);
      setSearchType("culture");
      setShowHistoricalResults(false);
      setShowCultureStockUsable(false);
      setSelectedCible(null); // Réinitialiser le filtre cible à chaque nouvelle recherche
      completedCultureSearch.current = null;
      setVisibleCultureResultCount(CULTURE_RESULT_PAGE_SIZE);
      const requestId = ++cultureSearchRequestId.current;

      setTimeout(async () => {
        if (requestId !== cultureSearchRequestId.current) return;
        const cultureSearchIndex = await prepareCultureSearch();
        if (requestId !== cultureSearchRequestId.current) return;
        const searchDay = regulatoryDateRef.current;
        const found = cultureSearchIndex.search(cultureName, typeFilter, { mode: "all", today: searchDay });

        setResults(found.products);
        setCultureRegulatoryResult(found);
        setCultureCiblesByAmm(found.ciblesByAmm);
        setCultureBeeRestrictedAmms(found.beeRestrictedAmms);
        setCultureBeeWarningsByAmm(found.beeWarningsByAmm);
        completedCultureSearch.current = { name: cultureName, type: typeFilter, index: deferredCultureSearchIndex, today: searchDay };
        setHasSearched(true);
        setIsSearching(false);

        // Remonter en haut pour voir les filtres (type + cible) dès l'affichage des résultats
        setTimeout(() => {
          scrollViewRef.current?.scrollTo({ y: 0, animated: true });
        }, 150);
      }, 100);
    },
    [prepareCultureSearch, deferredCultureSearchIndex],
  );

  // Recalcul technique seulement : ne jamais appeler performSearch/handleCultureSearch.
  // Les choix stocks/historique et la cible restent inchangés lors d'un minuit ou d'une mise à jour.
  useEffect(() => {
    const previous = completedCultureSearch.current;
    if (searchType !== "culture" || !hasSearched || !previous) return;
    if (previous.today === today && previous.index === deferredCultureSearchIndex) return;
    let cancelled = false;
    const requestId = ++cultureSearchRequestId.current;
    void prepareCultureSearch().then((index) => {
      if (cancelled || requestId !== cultureSearchRequestId.current) return;
      const found = index.search(previous.name, previous.type, { mode: "all", today });
      completedCultureSearch.current = { ...previous, index: deferredCultureSearchIndex, today };
      setResults(found.products);
      setCultureRegulatoryResult(found);
      setCultureCiblesByAmm(found.ciblesByAmm);
      setCultureBeeRestrictedAmms(found.beeRestrictedAmms);
      setCultureBeeWarningsByAmm(found.beeWarningsByAmm);
    });
    return () => { cancelled = true; };
  }, [today, deferredCultureSearchIndex, prepareCultureSearch, searchType, hasSearched, cultureRegulatoryResult]);

  const handleCultureSearch = useCallback(
    async (
      cultureName?: string,
      typeFilter: TypeFilter = selectedTypeFilter,
    ) => {
      const name = cultureName || cultureQuery.trim();
      if (!name) return;

      if (!isPremium) {
        showPremiumRequired("La recherche par culture et intervention");
        return;
      }

      prepareCultureFilterInteraction(Keyboard.dismiss);
      // Afficher l'écran de travail sans attendre la lecture asynchrone du quota.
      setSearchType("culture");
      setIsSearching(true);

      const canDo = await performSearch();
      if (!canDo) {
        setIsSearching(false);
        Alert.alert(
          "Limite atteinte",
          "Vous avez atteint la limite de 50 recherches gratuites ce mois-ci. Passez à Premium pour des recherches illimitées.",
          [
            { text: "Annuler", style: "cancel" },
            { text: "Voir Premium", onPress: () => router.push("/premium") },
          ],
        );
        return;
      }

      setCultureQuery(name);
      setSelectedTypeFilter(typeFilter);
      setShowCultureSuggestions(false);
      searchByCulture(name, typeFilter);
    },
    [cultureQuery, selectedTypeFilter, performSearch, router, searchByCulture, isPremium, showPremiumRequired],
  );

  // Relancer la recherche par culture quand le filtre de type change
  const handleTypeFilterChange = useCallback(
    (filter: TypeFilter) => {
      if (!isPremium) {
        showPremiumRequired("La recherche par culture et intervention");
        return;
      }
      // Sur Android, conserver le premier appui du filtre et fermer le clavier
      // dans la même action, au lieu de le laisser consommer le toucher.
      prepareCultureFilterInteraction(Keyboard.dismiss);
      setSelectedTypeFilter(filter);
      const cultureName = cultureQuery.trim();
      if (!cultureName) return;

      if (searchType === "culture" && hasSearched) {
        searchByCulture(cultureName, filter);
      } else {
        // Un premier appui sur Herbicide/Fongicide/Insecticide lance directement
        // la recherche sans obliger l'utilisateur à appuyer aussi sur le bouton vert.
        void handleCultureSearch(cultureName, filter);
      }
    },
    [
      searchType,
      hasSearched,
      cultureQuery,
      searchByCulture,
      handleCultureSearch,
      isPremium,
      showPremiumRequired,
    ],
  );

  const handleOpenEmergencyProduct = useCallback(
    (amm: string, productName: string) => {
      isNavigatingToProduct.current = true;
      router.push({
        pathname: "/product/[amm]",
        params: { amm, name: productName },
      });
    },
    [router],
  );

  // --- Recherche par nom/AMM ---
  const doSearch = useCallback(
    (searchQuery: string, type: "name" | "substance" = "name") => {
      setIsSearching(true);
      setSearchType(type);
      setShowHistoricalResults(false);
      setCultureRegulatoryResult(null);
      completedCultureSearch.current = null;
      ++cultureSearchRequestId.current;
        setTimeout(() => {
          const found =
          type === "substance"
            ? searchBySubstance(
                searchQuery,
                10000,
                dynamicProducts,
                dynamicRiskPhrases,
              )
            : searchProducts(
                searchQuery,
                50,
                dynamicProducts,
                dynamicRiskPhrases,
              );
        setResults(found);
        setHasSearched(true);
        setIsSearching(false);

        setTimeout(() => {
          resultsRef.current?.measureLayout(
            // @ts-ignore
            scrollViewRef.current?.getInnerViewNode?.(),
            (_x: number, y: number) => {
              scrollViewRef.current?.scrollTo({ y: y - 20, animated: true });
            },
            () => {},
          );
        }, 200);
      }, 250);
    },
    [dynamicProducts, dynamicRiskPhrases],
  );

  useEffect(() => {
    if (params.q && !autoSearchDone) {
      setAutoSearchDone(true);
      doSearch(params.q);
    }
  }, [params.q, autoSearchDone, doSearch]);

  useFocusEffect(
    useCallback(() => {
      if (isNavigatingToProduct.current) {
        isNavigatingToProduct.current = false;
        setTimeout(() => {
          scrollViewRef.current?.scrollTo({
            y: savedScrollY.current,
            animated: false,
          });
        }, 50);
        return;
      }
      if (!params.q) {
        setQuery("");
        setSubstanceQuery("");
        setCultureQuery("");
        setResults([]);
        setHasSearched(false);
        setShowHistoricalResults(false);
        setShowCultureStockUsable(false);
        setCultureRegulatoryResult(null);
        completedCultureSearch.current = null;
        ++cultureSearchRequestId.current;
        setSelectedTypeFilter("Tous");
        setShowCultureSuggestions(false);
        savedScrollY.current = 0;
      }
    }, [params.q]),
  );

  const handleSearch = useCallback(async () => {
    if (!query.trim()) return;
    // Afficher immédiatement un retour visuel, y compris pendant la vérification
    // asynchrone du quota, avant le calcul du catalogue local.
    setSearchType("name");
    setIsSearching(true);
    const canDo = await performSearch();
    if (!canDo) {
      setIsSearching(false);
      Alert.alert(
        "Limite atteinte",
        "Vous avez atteint la limite de 50 recherches gratuites ce mois-ci. Passez à Premium pour des recherches illimitées.",
        [
          { text: "Annuler", style: "cancel" },
          { text: "Voir Premium", onPress: () => router.push("/premium") },
        ],
      );
      return;
    }
    doSearch(query.trim(), "name");
  }, [query, performSearch, router, doSearch]);

  const handleSubstanceSearch = useCallback(async () => {
    if (!substanceQuery.trim()) return;
    if (!isPremium) {
      showPremiumRequired("La recherche par matière active");
      return;
    }
    // Ne pas laisser la vérification du quota donner l’impression que le bouton
    // n’a pas fonctionné lorsque le catalogue contient beaucoup de produits.
    setSearchType("substance");
    setIsSearching(true);
    const canDo = await performSearch();
    if (!canDo) {
      setIsSearching(false);
      Alert.alert(
        "Limite atteinte",
        "Vous avez atteint la limite de 50 recherches gratuites ce mois-ci. Passez à Premium pour des recherches illimitées.",
        [
          { text: "Annuler", style: "cancel" },
          { text: "Voir Premium", onPress: () => router.push("/premium") },
        ],
      );
      return;
    }
    doSearch(substanceQuery.trim(), "substance");
  }, [substanceQuery, performSearch, router, doSearch, isPremium, showPremiumRequired]);

  const handleScan = useCallback(() => {
    if (!isPremium) {
      showPremiumRequired("La reconnaissance d’un produit par photo");
      return;
    }
    router.push("/scan" as any);
  }, [router, isPremium, showPremiumRequired]);

  const renderProduct = useCallback(
    ({ item, section }: { item: ClassifiedProduct; section: SearchRegulatorySection }) => {
      const inStock = isProductNameInStock(item, stock);
      const stockItem = inStock
        ? stock.find(
            (stockEntry) =>
              stockEntry.amm === item.amm &&
              isProductNameInStock(item, [stockEntry]),
          )
        : undefined;
      const stockLabel = stockItem
        ? `En stock : ${formatStockQuantity(stockItem.quantite)} ${stockItem.unite}`
        : "En stock";
      // Les restrictions issues du CSV produit s'appliquent à l'AMM entière
      // et doivent donc rester visibles dans une recherche par nom/AMM aussi.
      // Les restrictions propres à une ligne d'usage sont ajoutées pour la
      // recherche par culture.
      const metadata = resultMetadata.get(`${section}:${item.amm}`);
      const beeWarningLevel = metadata?.beeWarningLevel;
      const hasBeeRestriction = Boolean(
        beeWarningLevel ||
        (searchType === "culture" && cultureBeeRestrictedAmms.has(item.amm)),
      );
      const hasClosedShelterOnlyUsage = metadata?.hasClosedShelterOnlyUsage;

      return (
        <Pressable
          style={({ pressed }) => [
            styles.resultCard,
            inStock && styles.resultCardInStock,
            pressed && { opacity: 0.7 },
          ]}
          onPress={() => {
            isNavigatingToProduct.current = true;
            router.push({
              pathname: "/product/[amm]" as any,
              params: {
                amm: item.amm,
                name: item.matchedName || item.nom,
                // Passer la culture sélectionnée pour pré-filtrer les usages autorisés
                ...(searchType === "culture" && cultureQuery.trim()
                  ? { culture: cultureQuery.trim() }
                  : {}),
              },
            });
          }}
          accessibilityRole="button"
          accessibilityLabel={`${item.matchedName || item.nom}${inStock ? ", en stock" : ""}`}
        >
          <View style={styles.resultTitleRow}>
            <View style={styles.resultTitleContainer}>
              <Text style={styles.resultName}>
                {item.matchedName || item.nom}
              </Text>
              {item.matchedName && (
                <Text style={styles.resultSecondary}>
                  {searchType === "substance"
                    ? `(Nom secondaire · principal : ${item.nom})`
                    : `(Nom principal : ${item.nom})`}
                </Text>
              )}
              {searchType === "substance" && !item.matchedName && (
                <Text style={styles.resultSecondary}>(Nom principal)</Text>
              )}
            </View>
            <View style={styles.resultBadges}>
              {hasBeeRestriction && (
                <Pressable
                  style={[
                    styles.beeBadge,
                    beeWarningLevel === "restricted-during-flowering" &&
                      styles.beeBadgeFlowering,
                    beeWarningLevel === "restricted-in-presence-of-bees" &&
                      styles.beeBadgePresence,
                  ]}
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={`Avertissement abeilles : ${getBeeWarningLabel(
                    beeWarningLevel ?? "conditional",
                  )}`}
                  accessibilityHint="Touchez pour afficher l’explication du logo Abeille"
                  onPress={() =>
                    handleBeeBadgePress(beeWarningLevel ?? "conditional")
                  }
                >
                  <Text style={styles.beeBadgeText}>🐝</Text>
                </Pressable>
              )}
              {hasClosedShelterOnlyUsage && (
                <ClosedShelterBadge />
              )}
              {inStock && (
                <View style={styles.stockBadge}>
                  <IconSymbol
                    name="checkmark.circle.fill"
                    size={14}
                    color="#15803D"
                  />
                  <Text style={styles.stockBadgeText}>{stockLabel}</Text>
                </View>
              )}
            </View>
          </View>
          <View style={styles.resultBottomRow}>
            <View style={styles.resultCardContent}>
              <Text style={styles.resultAMM}>AMM : {item.amm}</Text>
              <Text style={styles.resultInfo} numberOfLines={1}>
                {item.titulaire}
              </Text>
            </View>
            <View
              style={[
                styles.badge,
                {
                  backgroundColor: getClassificationBgColor(
                    item.classification,
                  ),
                },
              ]}
            >
              <Text
                style={[
                  styles.badgeText,
                  { color: getClassificationColor(item.classification) },
                ]}
              >
                {getClassificationLabel(item.classification, item.fonctions)}
              </Text>
            </View>
          </View>
          <Text style={styles.resultSourceState}>
            État AMM (source) : {item.etat || "Non renseigné"}
          </Text>
          {metadata?.label ? (
            <View style={styles.regulatoryBanner}>
              <IconSymbol name="exclamationmark.triangle.fill" size={16} color="#B45309" />
              <Text style={styles.regulatoryBannerText}>{metadata.label}</Text>
            </View>
          ) : null}
        </Pressable>
      );
    },
    [
      router,
      searchType,
      cultureQuery,
      cultureBeeRestrictedAmms,
      resultMetadata,
      handleBeeBadgePress,
      stock,
    ],
  );

  // Titre du résultat selon le type de recherche
  const resultsTitle = useMemo(() => {
    if (searchType === "culture") {
      const filterLabel =
        selectedTypeFilter !== "Tous" ? ` — ${selectedTypeFilter}` : "";
      const cibleLabel = selectedCible ? ` · ${selectedCible}` : "";
      return `Résultats sur ${cultureQuery}${filterLabel}${cibleLabel}`;
    }
    if (searchType === "substance") {
      const first = alphabeticalSubstanceResults[0];
      const order = first && isProductNameInStock(first.item, stock)
        ? "Votre stock, puis ordre alphabétique" : "Résultats par ordre alphabétique";
      return `${order} (${alphabeticalSubstanceResults.length})`;
    }
    return "Résultats par statut des usages";
  }, [
    searchType,
    cultureQuery,
    selectedTypeFilter,
    selectedCible,
    alphabeticalSubstanceResults,
    stock,
  ]);

  const isCultureSearchLoading = isSearching && searchType === "culture";
  const isManualSearchLoading = isSearching && searchType !== "culture";
  const searchLoadingDescription =
    searchType === "substance"
      ? `Recherche des produits contenant « ${substanceQuery.trim()} »`
      : `Recherche des produits correspondant à « ${query.trim()} »`;
  const cultureSearchLoadingDescription = getCultureSearchLoadingDescription(
    cultureQuery,
    selectedTypeFilter,
  );

  return (
    <ScreenContainer containerClassName="bg-primary">
      {/* Header */}
      <View style={styles.header}>
        {!isPremium && (
          <View style={styles.remainingBadge}>
            <Text style={styles.remainingText}>
              {remainingSearches === Infinity
                ? "Recherches illimitées"
                : `${remainingSearches} recherche${remainingSearches > 1 ? "s" : ""} restante${remainingSearches > 1 ? "s" : ""}`}
            </Text>
          </View>
        )}
        {isDevelopmentPreview && (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Réinitialiser le compteur de test"
              style={({ pressed }) => [
                styles.resetDevelopmentButton,
                pressed && { opacity: 0.75 },
              ]}
              onPress={async () => {
                await resetDevelopmentSearchCount();
                setDevelopmentCounterReset(true);
                setTimeout(() => setDevelopmentCounterReset(false), 1800);
              }}
            >
              <Text style={styles.resetDevelopmentButtonText}>
                Réinitialiser le compteur de test
              </Text>
            </Pressable>
            {developmentCounterReset && (
              <Text style={styles.resetDevelopmentConfirmation}>
                Compteur réinitialisé : 50 recherches mensuelles
              </Text>
            )}
          </>
        )}
      </View>

      <View style={styles.content}>
        {isCultureSearchLoading ? (
          <View
            style={styles.cultureLoadingScreen}
            accessibilityRole="progressbar"
            accessibilityLabel="Recherche par culture en cours"
            accessibilityState={{ busy: true }}
          >
            <View style={styles.cultureLoadingIcon}>
              <IconSymbol name="leaf.fill" size={36} color="#2E7D32" />
            </View>
            <ActivityIndicator size="large" color="#2E7D32" />
            <Text style={styles.cultureLoadingTitle}>Recherche en cours…</Text>
            <Text style={styles.cultureLoadingDescription}>
              {cultureSearchLoadingDescription}
            </Text>
            <Text style={styles.cultureLoadingHint}>
              Nous vérifions les produits autorisés et leurs usages E‑Phy.
            </Text>
          </View>
        ) : isManualSearchLoading ? (
          <View
            style={styles.manualLoadingScreen}
            accessibilityRole="progressbar"
            accessibilityLabel="Recherche manuelle en cours"
            accessibilityState={{ busy: true }}
          >
            <View style={styles.manualLoadingIconLarge}>
              <IconSymbol name="magnifyingglass" size={42} color="#0a7ea5" />
            </View>
            <View style={styles.loadingTitleRow}>
              <Text style={styles.manualLoadingTitle}>Recherche en cours…</Text>
              <ActivityIndicator size="small" color="#0a7ea5" />
            </View>
            <Text style={styles.manualLoadingDescription}>
              {searchLoadingDescription}
            </Text>
            <Text style={styles.manualLoadingHint}>
              Nous vérifions les produits et leurs informations E‑Phy.
            </Text>
          </View>
        ) : (
          <>
            {/* Bouton Nouvelle recherche */}
            {hasSearched && (
              <Pressable
                style={({ pressed }) => [
                  styles.newSearchButton,
                  pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
                ]}
                onPress={() => {
                  setQuery("");
                  setSubstanceQuery("");
                  setCultureQuery("");
                  setResults([]);
                  setHasSearched(false);
                  setShowHistoricalResults(false);
                  setShowCultureStockUsable(false);
                  setCultureRegulatoryResult(null);
                  completedCultureSearch.current = null;
                  ++cultureSearchRequestId.current;
                  setSelectedTypeFilter("Tous");
                  setShowCultureSuggestions(false);
                }}
              >
                <IconSymbol name="plus.circle.fill" size={20} color="#FFFFFF" />
                <Text style={styles.newSearchButtonText}>
                  Nouvelle recherche
                </Text>
              </Pressable>
            )}

            <ScrollView
              ref={scrollViewRef}
              contentContainerStyle={{ flexGrow: 1, paddingBottom: 20 }}
              showsVerticalScrollIndicator={false}
              // Le premier toucher doit sélectionner la suggestion même si le
              // clavier iOS est encore ouvert. La fermeture est déclenchée par
              // le handler de la suggestion après la mise à jour du champ.
              keyboardShouldPersistTaps="always"
              onScroll={(e) => {
                savedScrollY.current = e.nativeEvent.contentOffset.y;
              }}
              scrollEventThrottle={16}
            >
              {/* Formulaires de recherche — masqués quand résultats affichés */}
              {!hasSearched && (
                <>
                  <View style={styles.searchIntro}>
                    <Text style={styles.searchIntroTitle}>
                      Comment souhaitez-vous rechercher ?
                    </Text>
                    <Text style={styles.searchIntroText}>
                      Choisissez la méthode la plus adaptée à l’information dont
                      vous disposez.
                    </Text>
                  </View>

                  {/* Recherche par produit */}
                  <View style={styles.searchMethodCard}>
                    <View style={styles.searchMethodHeader}>
                      <View
                        style={[
                          styles.searchMethodIcon,
                          styles.searchMethodIconBlue,
                        ]}
                      >
                        <IconSymbol
                          name="magnifyingglass"
                          size={22}
                          color="#0A7EA5"
                        />
                      </View>
                      <View style={styles.searchMethodHeaderText}>
                        <Text style={styles.searchMethodTitle}>
                          Par produit ou n° AMM
                        </Text>
                        <Text style={styles.searchMethodDescription}>
                          Retrouvez un produit à partir de son nom commercial ou
                          de son numéro d’autorisation.
                        </Text>
                      </View>
                    </View>
                    <TextInput
                      style={styles.input}
                      placeholder="Nom du produit ou n° AMM"
                      placeholderTextColor="#9BA1A6"
                      value={query}
                      onChangeText={setQuery}
                      returnKeyType="search"
                      onSubmitEditing={handleSearch}
                      autoCorrect={false}
                      accessibilityLabel="Rechercher un produit par nom ou numéro AMM"
                    />
                    <Pressable
                      style={({ pressed }) => [
                        styles.searchButton,
                        pressed && {
                          opacity: 0.85,
                          transform: [{ scale: 0.97 }],
                        },
                      ]}
                      onPress={handleSearch}
                    >
                      <IconSymbol
                        name="magnifyingglass"
                        size={22}
                        color="#FFFFFF"
                      />
                      <Text style={styles.searchButtonText}>
                        Rechercher un produit
                      </Text>
                    </Pressable>
                  </View>

                  {/* Recherche par matière active */}
                  <View style={styles.searchMethodCard}>
                    <View style={styles.searchMethodHeader}>
                      <View
                        style={[
                          styles.searchMethodIcon,
                          styles.searchMethodIconTeal,
                        ]}
                      >
                        <IconSymbol name="molecule" size={22} color="#0F766E" />
                      </View>
                      <View style={styles.searchMethodHeaderText}>
                        <Text style={styles.searchMethodTitle}>
                          Par matière active <Text style={styles.premiumTag}>PREMIUM</Text>
                        </Text>
                        <Text style={styles.searchMethodDescription}>
                          Identifiez tous les produits contenant une substance
                          active donnée.
                        </Text>
                      </View>
                    </View>
                    <TextInput
                      style={styles.input}
                      placeholder="Ex. glyphosate, fluroxypyr…"
                      placeholderTextColor="#9BA1A6"
                      value={substanceQuery}
                      onChangeText={setSubstanceQuery}
                      returnKeyType="search"
                      onSubmitEditing={handleSubstanceSearch}
                      autoCorrect={false}
                      autoCapitalize="none"
                      accessibilityLabel="Rechercher par matière active"
                    />
                    <Pressable
                      style={({ pressed }) => [
                        styles.searchButton,
                        pressed && {
                          opacity: 0.85,
                          transform: [{ scale: 0.97 }],
                        },
                      ]}
                      onPress={handleSubstanceSearch}
                    >
                      <IconSymbol name="molecule" size={22} color="#FFFFFF" />
                      <Text style={styles.searchButtonText}>
                        Rechercher une matière active
                      </Text>
                    </Pressable>
                  </View>

                  {/* Recherche par culture */}
                  <View style={styles.searchMethodCard}>
                    <View style={styles.searchMethodHeader}>
                      <View
                        style={[
                          styles.searchMethodIcon,
                          styles.searchMethodIconGreen,
                        ]}
                      >
                        <IconSymbol
                          name="leaf.fill"
                          size={22}
                          color="#2E7D32"
                        />
                      </View>
                      <View style={styles.searchMethodHeaderText}>
                        <Text style={styles.searchMethodTitle}>
                          Par culture <Text style={styles.premiumTag}>PREMIUM</Text>
                        </Text>
                        <Text style={styles.searchMethodDescription}>
                          Consultez les produits autorisés pour une culture et
                          filtrez par opération.
                        </Text>
                      </View>
                    </View>
                    <View style={{ position: "relative" }}>
                      <TextInput
                        style={styles.input}
                        placeholder="Ex. blé, vigne, maïs, tomate…"
                        placeholderTextColor="#9BA1A6"
                        value={cultureQuery}
                        onChangeText={(text) => {
                          setCultureQuery(text);
                          setShowCultureSuggestions(true);
                        }}
                        // Les suggestions utilisent immédiatement les libellés légers des
                        // usages. Ne pas construire ici l'index complet (produits + risques
                        // + usages) : sur Android, ce calcul bloque le clavier plusieurs
                        // secondes avant la première proposition.
                        onFocus={() =>
                          setShowCultureSuggestions(
                            Boolean(cultureQuery.trim()),
                          )
                        }
                        returnKeyType="search"
                        onSubmitEditing={() => handleCultureSearch()}
                        autoCorrect={false}
                        autoCapitalize="words"
                        accessibilityLabel="Rechercher par culture"
                      />
                      {showCultureSuggestions &&
                        cultureSuggestions.length > 0 && (
                          <View style={styles.suggestionsContainer}>
                            {cultureSuggestions.map((suggestion) => (
                              <Pressable
                                key={suggestion.value}
                                style={({ pressed }) => [
                                  styles.suggestionItem,
                                  pressed && { backgroundColor: "#F0F9FF" },
                                ]}
                                onPress={() => {
                                  setCultureQuery(suggestion.value);
                                  setShowCultureSuggestions(false);
                                  // Laisser iOS terminer le onPress avant de
                                  // fermer le clavier évite que le premier clic
                                  // soit interprété comme un simple dismiss.
                                  requestAnimationFrame(() =>
                                    Keyboard.dismiss(),
                                  );
                                }}
                              >
                                <Text style={styles.suggestionText}>
                                  {suggestion.label}
                                </Text>
                              </Pressable>
                            ))}
                          </View>
                        )}
                    </View>
                    <Text style={styles.filterLabel}>Opération recherchée</Text>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      keyboardShouldPersistTaps="handled"
                      style={{ marginBottom: 12 }}
                      contentContainerStyle={{ gap: 8, paddingRight: 4 }}
                    >
                      {TYPE_FILTERS.map((filter) => (
                        <Pressable
                          key={filter}
                          style={({ pressed }) => [
                            styles.typeFilterButton,
                            selectedTypeFilter === filter &&
                              styles.typeFilterButtonActive,
                            pressed && { opacity: 0.8 },
                          ]}
                          onPress={() => handleTypeFilterChange(filter)}
                        >
                          <Text
                            style={[
                              styles.typeFilterText,
                              selectedTypeFilter === filter &&
                                styles.typeFilterTextActive,
                            ]}
                          >
                            {filter}
                          </Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                    <Pressable
                      style={({ pressed }) => [
                        styles.cultureSearchButton,
                        pressed && {
                          opacity: 0.85,
                          transform: [{ scale: 0.97 }],
                        },
                      ]}
                      onPress={() => handleCultureSearch()}
                    >
                      <IconSymbol name="leaf.fill" size={22} color="#FFFFFF" />
                      <Text style={styles.searchButtonText}>
                        Rechercher par culture
                      </Text>
                    </Pressable>
                  </View>

                  {/* Recherche par photo */}
                  <View style={styles.searchMethodCard}>
                    <View style={styles.searchMethodHeader}>
                      <View
                        style={[
                          styles.searchMethodIcon,
                          styles.searchMethodIconOrange,
                        ]}
                      >
                        <IconSymbol
                          name="camera.fill"
                          size={22}
                          color="#C2410C"
                        />
                      </View>
                      <View style={styles.searchMethodHeaderText}>
                        <Text style={styles.searchMethodTitle}>
                          Par photo d’étiquette <Text style={styles.premiumTag}>PREMIUM</Text>
                        </Text>
                        <Text style={styles.searchMethodDescription}>
                          Photographiez l’étiquette d’un bidon pour identifier
                          automatiquement le produit.
                        </Text>
                      </View>
                    </View>
                    <Pressable
                      style={({ pressed }) => [
                        styles.scanButton,
                        pressed && {
                          opacity: 0.85,
                          transform: [{ scale: 0.97 }],
                        },
                      ]}
                      onPress={handleScan}
                      accessibilityRole="button"
                      accessibilityLabel="Scanner une étiquette"
                    >
                      <IconSymbol
                        name="camera.fill"
                        size={22}
                        color="#FFFFFF"
                      />
                      <Text style={styles.searchButtonText}>
                        Scanner une étiquette
                      </Text>
                    </Pressable>
                  </View>
                </>
              )}

              {/* Filtres de type affichés dans les résultats culture */}
              {!isSearching && hasSearched && searchType === "culture" && (
                <View ref={filtersRef} style={{ marginBottom: 12 }}>
                  <Text style={styles.cultureResultTitle}>
                    Usages sur :{" "}
                    <Text style={{ color: "#0a7ea5" }}>{cultureQuery}</Text>
                  </Text>
                  {/* Filtre par type (Herbicide, Fongicide...) */}
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                    style={{ marginTop: 8 }}
                    contentContainerStyle={{ gap: 8, paddingRight: 4 }}
                  >
                    {TYPE_FILTERS.map((filter) => (
                      <Pressable
                        key={filter}
                        style={({ pressed }) => [
                          styles.typeFilterButton,
                          selectedTypeFilter === filter &&
                            styles.typeFilterButtonActive,
                          pressed && { opacity: 0.8 },
                        ]}
                        onPress={() => handleTypeFilterChange(filter)}
                      >
                        <Text
                          style={[
                            styles.typeFilterText,
                            selectedTypeFilter === filter &&
                              styles.typeFilterTextActive,
                          ]}
                        >
                          {filter}
                        </Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                  {/* Filtre par cible/maladie (si des cibles sont disponibles) */}
                  {availableCibles.length > 0 && (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      keyboardShouldPersistTaps="handled"
                      style={{ marginTop: 8 }}
                      contentContainerStyle={{ gap: 8, paddingRight: 4 }}
                    >
                      <Pressable
                        style={[
                          styles.cibleFilterButton,
                          selectedCible === null &&
                            styles.cibleFilterButtonActive,
                        ]}
                        onPress={() => setSelectedCible(null)}
                      >
                        <Text
                          style={[
                            styles.cibleFilterText,
                            selectedCible === null &&
                              styles.cibleFilterTextActive,
                          ]}
                        >
                          Toutes cibles
                        </Text>
                      </Pressable>
                      {availableCibles.map((cible) => (
                        <Pressable
                          key={cible}
                          style={[
                            styles.cibleFilterButton,
                            selectedCible === cible &&
                              styles.cibleFilterButtonActive,
                          ]}
                          onPress={() =>
                            setSelectedCible(
                              selectedCible === cible ? null : cible,
                            )
                          }
                        >
                          <Text
                            style={[
                              styles.cibleFilterText,
                              selectedCible === cible &&
                                styles.cibleFilterTextActive,
                            ]}
                          >
                            {cible}
                          </Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                  )}
                </View>
              )}

              {/* Aucun résultat */}
              {!isSearching &&
                hasSearched &&
                displayedResultCount === 0 &&
                emergencyResults.length === 0 && (
                  <View style={styles.emptyContainer}>
                    <Text style={styles.emptyText}>
                      {searchType === "culture"
                        ? `Aucun usage autorisé ni stock encore utilisable trouvé sur "${cultureQuery}"${selectedTypeFilter !== "Tous" ? ` pour le type "${selectedTypeFilter}"` : ""}${selectedCible ? ` · ${selectedCible}` : ""}`
                        : `Aucun usage autorisé ni stock encore utilisable trouvé pour "${searchType === "substance" ? substanceQuery : query}"`}
                    </Text>
                  </View>
                )}

              {!isSearching &&
                hasSearched &&
                cultureStockFallback && (
                  <View style={styles.retiredFallbackNotice}>
                    <Text style={styles.retiredFallbackTitle}>
                      Aucun usage autorisé trouvé
                    </Text>
                    <Text style={styles.retiredFallbackText}>
                      Pour cette culture et cette cible, les stocks encore utilisables
                      sont affichés automatiquement lorsqu’un délai officiel le permet.
                      Le retrait de l’AMM reste inchangé ; vérifier chaque usage avant emploi.
                    </Text>
                  </View>
                )}

              {!isSearching && hasSearched && (
                <View style={styles.regulatoryControls}>
                  {searchType === "culture" && !showStockUsableSection && sortedRegulatorySections.stockUsable.length > 0 && (
                    <Pressable
                      style={({ pressed }) => [styles.showMoreButton, pressed && { opacity: 0.8 }]}
                      accessibilityRole="button"
                      accessibilityLabel="Voir les stocks encore utilisables"
                      onPress={() => setShowCultureStockUsable(true)}
                    >
                      <Text style={styles.showMoreButtonText}>
                        Voir les stocks encore utilisables ({sortedRegulatorySections.stockUsable.length})
                      </Text>
                    </Pressable>
                  )}
                  {sortedRegulatorySections.historical.length > 0 && (
                    <Pressable
                      style={({ pressed }) => [styles.historicalButton, pressed && { opacity: 0.8 }]}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: showHistoricalResults }}
                      onPress={() => setShowHistoricalResults((shown) => !shown)}
                    >
                      <Text style={styles.historicalButtonText}>
                        {showHistoricalResults ? "Masquer l’historique" : "Voir l’historique des usages retirés"} ({sortedRegulatorySections.historical.length})
                      </Text>
                    </Pressable>
                  )}
                </View>
              )}

              {/* Les dérogations temporaires sont prioritaires : elles peuvent répondre à un besoin urgent. */}
              {!isSearching && hasSearched && emergencyResults.length > 0 && (
                <View style={styles.emergencyResultsSection}>
                  <View style={styles.emergencyResultsHeader}>
                    <Text style={styles.emergencyResultsTitle}>
                      Autorisations d’urgence — 120 jours
                    </Text>
                    <Text style={styles.emergencyResultsCount}>
                      {emergencyResults.length} décision
                      {emergencyResults.length > 1 ? "s" : ""} active
                      {emergencyResults.length > 1 ? "s" : ""}
                    </Text>
                  </View>
                  <Text style={styles.emergencyResultsHint}>
                    Dérogations temporaires Article 53 correspondant à la
                    culture et à l’opération sélectionnées.
                  </Text>
                  {sortedEmergencyResults.map((authorization) => {
                    const stockItem = stockByAmm.get(authorization.amm);
                    return (
                      <Pressable
                        key={authorization.id}
                        style={({ pressed }) => [
                          styles.emergencyResultCard,
                          stockItem && styles.emergencyResultInStock,
                          pressed && { opacity: 0.72 },
                        ]}
                        onPress={() =>
                          handleOpenEmergencyProduct(
                            authorization.amm,
                            authorization.productName,
                          )
                        }
                        accessibilityRole="button"
                        accessibilityLabel={`Ouvrir la fiche de ${authorization.productName}, autorisation d’urgence`}
                      >
                        <View style={styles.emergencyResultTopRow}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.emergencyResultName}>
                              {authorization.productName}
                            </Text>
                            {stockItem && (
                              <View style={styles.stockBadge}>
                                <IconSymbol
                                  name="checkmark.circle.fill"
                                  size={14}
                                  color="#15803D"
                                />
                                <Text style={styles.stockBadgeText}>
                                  En stock :{" "}
                                  {formatStockQuantity(stockItem.quantite)}{" "}
                                  {stockItem.unite}
                                </Text>
                              </View>
                            )}
                          </View>
                          <View style={styles.emergencyValidityBadge}>
                            <Text style={styles.emergencyValidityText}>
                              Jusqu’au{" "}
                              {formatEmergencyAuthorizationDate(
                                authorization.expiresAt,
                              )}
                            </Text>
                          </View>
                        </View>
                        <Text style={styles.emergencyResultAmm}>
                          AMM : {authorization.amm}
                        </Text>
                        <Text style={styles.emergencyResultLabel}>
                          Culture(s) : {authorization.cultures}
                        </Text>
                        <Text style={styles.emergencyResultLabel}>
                          Cible : {authorization.purpose}
                        </Text>
                        <Text style={styles.emergencyResultLink}>
                          Voir la fiche et la décision officielle ›
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}

              {/* Résultats */}
              {!isSearching && hasSearched && displayedResultCount > 0 && (
                <View ref={resultsRef} style={{ marginTop: 16 }}>
                  <Text style={styles.helpHint}>
                    ℹ️ Cliquez sur un produit pour plus de détails (Usages,
                    matière active…)
                  </Text>
                  <Text style={styles.resultsCount}>{resultsTitle}</Text>
                  {searchType === "substance" ? alphabeticalSubstanceResults.map(({ item, section }) => (
                    <View key={JSON.stringify([item.amm, item.matchedName || item.nom])}>
                      {renderProduct({ item, section })}
                    </View>
                  )) : displayedSections.map((section) => {
                    if (section.products.length === 0) return null;
                    const visibleProducts = searchType === "culture"
                      ? section.products.slice(0, visibleCultureResultCount) : section.products;
                    return (
                      <View key={section.key} style={styles.regulatorySection}>
                        <Text style={[
                          styles.regulatorySectionTitle,
                          section.key === "stockUsable" && styles.regulatorySectionTitleStock,
                          section.key === "historical" && styles.regulatorySectionTitleHistorical,
                        ]}>
                          {section.title} ({section.products.length})
                        </Text>
                        {section.key === "stockUsable" && (
                          <Text style={styles.regulatorySectionHint}>
                            Usages retirés avec un délai d’utilisation encore ouvert. Cela n’autorise ni tous les usages ni l’achat au-delà du délai de distribution.
                          </Text>
                        )}
                        {section.key === "historical" && (
                          <Text style={styles.regulatorySectionHint}>
                            Historique informatif : aucune utilisation ne peut être déduite d’un délai expiré, absent ou incohérent.
                          </Text>
                        )}
                        {visibleProducts.map((item, index) => (
                          <View key={`${section.key}-${item.amm}-${item.nom}-${index}`}>
                            {renderProduct({ item, section: section.key })}
                          </View>
                        ))}
                        {searchType === "culture" && section.products.length > visibleProducts.length && (
                          <Pressable
                            style={({ pressed }) => [styles.showMoreButton, pressed && { opacity: 0.8 }]}
                            onPress={() => setVisibleCultureResultCount((count) => count + CULTURE_RESULT_PAGE_SIZE)}
                            accessibilityRole="button"
                          >
                            <Text style={styles.showMoreButtonText}>
                              Afficher les {Math.min(CULTURE_RESULT_PAGE_SIZE, section.products.length - visibleProducts.length)} produits suivants
                            </Text>
                          </Pressable>
                        )}
                      </View>
                    );
                  })}
                </View>
              )}

              {!hasSearched && !isSearching && (
                <View style={styles.hintCard}>
                  <Text style={styles.hintText}>
                    Recherchez par nom, AMM, matière active ou culture pour
                    trouver les produits autorisés
                  </Text>
                </View>
              )}
            </ScrollView>
          </>
        )}
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: "#0a7ea5",
    paddingHorizontal: 20,
    paddingBottom: 16,
    alignItems: "flex-start",
  },
  remainingBadge: {
    backgroundColor: "#FFFFFF",
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  remainingText: {
    fontSize: 14,
    fontWeight: "bold",
    color: "#EF4444",
  },
  resetDevelopmentButton: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.75)",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  resetDevelopmentButtonText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  resetDevelopmentConfirmation: {
    marginTop: 5,
    fontSize: 12,
    color: "#FFFFFF",
  },
  content: {
    flex: 1,
    backgroundColor: "#F5F5F5",
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  searchIntro: {
    marginBottom: 16,
  },
  searchIntroTitle: {
    fontSize: 22,
    fontWeight: "700",
    color: "#1A1A1A",
  },
  searchIntroText: {
    marginTop: 5,
    fontSize: 14,
    lineHeight: 20,
    color: "#687076",
  },
  searchMethodCard: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#E5E7EB",
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
  },
  searchMethodHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    marginBottom: 14,
  },
  searchMethodIcon: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  searchMethodIconBlue: {
    backgroundColor: "#E6F4FA",
  },
  searchMethodIconTeal: {
    backgroundColor: "#CCFBF1",
  },
  searchMethodIconGreen: {
    backgroundColor: "#DCFCE7",
  },
  searchMethodIconOrange: {
    backgroundColor: "#FFEDD5",
  },
  searchMethodHeaderText: {
    flex: 1,
  },
  searchMethodTitle: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "700",
    color: "#1A1A1A",
  },
  premiumTag: {
    fontSize: 10,
    lineHeight: 16,
    fontWeight: "800",
    color: "#B45309",
  },
  searchMethodDescription: {
    marginTop: 3,
    fontSize: 13,
    lineHeight: 18,
    color: "#687076",
  },
  filterLabel: {
    marginBottom: 8,
    fontSize: 13,
    fontWeight: "700",
    color: "#475569",
  },
  sectionTitle: {
    fontSize: 22,
    fontWeight: "bold",
    color: "#1A1A1A",
    marginBottom: 12,
  },
  input: {
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 16,
    color: "#1A1A1A",
    borderWidth: 1,
    borderColor: "#E5E7EB",
    marginBottom: 12,
  },
  searchButton: {
    backgroundColor: "#0a7ea5",
    borderRadius: 12,
    paddingVertical: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  cultureSearchButton: {
    backgroundColor: "#2E7D32",
    borderRadius: 12,
    paddingVertical: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  scanButton: {
    backgroundColor: "#0a7ea5",
    borderRadius: 12,
    paddingVertical: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  searchButtonText: {
    fontSize: 18,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  newSearchButton: {
    backgroundColor: "#0a7ea5",
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginBottom: 16,
  },
  newSearchButtonText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  scanHint: {
    fontSize: 14,
    color: "#687076",
    marginTop: 8,
    textAlign: "center",
  },
  // Autocomplétion cultures
  suggestionsContainer: {
    position: "absolute",
    top: 52,
    left: 0,
    right: 0,
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    zIndex: 100,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 4,
  },
  suggestionItem: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F3F4F6",
  },
  suggestionText: {
    fontSize: 15,
    color: "#1A1A1A",
  },
  // Filtres de type
  typeFilterButton: {
    backgroundColor: "#FFFFFF",
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: 1.5,
    borderColor: "#2E7D32",
  },
  typeFilterButtonActive: {
    backgroundColor: "#2E7D32",
  },
  typeFilterText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#2E7D32",
  },
  typeFilterTextActive: {
    color: "#FFFFFF",
  },
  // Filtre par cible/maladie
  cibleFilterButton: {
    backgroundColor: "#FFFFFF",
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderWidth: 1.5,
    borderColor: "#0a7ea5",
  },
  cibleFilterButtonActive: {
    backgroundColor: "#0a7ea5",
  },
  cibleFilterText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#0a7ea5",
  },
  cibleFilterTextActive: {
    color: "#FFFFFF",
  },
  // Résultats culture
  cultureResultTitle: {
    fontSize: 16,
    fontWeight: "bold",
    color: "#1A1A1A",
  },
  // Résultats communs
  loadingContainer: {
    marginTop: 40,
    marginHorizontal: 8,
    paddingHorizontal: 20,
    paddingVertical: 24,
    borderRadius: 16,
    backgroundColor: "#F0F9FC",
    borderWidth: 1,
    borderColor: "#B9E3EF",
    alignItems: "center",
    gap: 12,
  },
  manualLoadingIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "#DDF3F8",
    alignItems: "center",
    justifyContent: "center",
  },
  manualLoadingScreen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: "#FFFFFF",
    gap: 16,
  },
  manualLoadingIconLarge: {
    width: 92,
    height: 92,
    borderRadius: 46,
    backgroundColor: "#E4F5F9",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  manualLoadingTitle: {
    fontSize: 24,
    fontWeight: "700",
    color: "#1A1A1A",
    textAlign: "center",
  },
  manualLoadingDescription: {
    fontSize: 15,
    color: "#164E63",
    textAlign: "center",
  },
  manualLoadingHint: {
    fontSize: 13,
    color: "#687076",
    textAlign: "center",
  },
  loadingText: {
    fontSize: 16,
    fontWeight: "700",
    color: "#0A5F78",
  },
  manualLoadingBanner: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    backgroundColor: "#F0F9FC",
    borderWidth: 1,
    borderColor: "#B9E3EF",
    gap: 12,
  },
  manualLoadingTextBlock: {
    flex: 1,
    gap: 2,
  },
  loadingTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  loadingDescription: {
    fontSize: 14,
    color: "#164E63",
    textAlign: "center",
  },
  loadingHint: {
    fontSize: 12,
    color: "#687076",
    textAlign: "center",
  },
  cultureLoadingScreen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 16,
  },
  cultureLoadingIcon: {
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: "#E8F5E9",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  cultureLoadingTitle: {
    fontSize: 24,
    fontWeight: "700",
    color: "#1A1A1A",
    textAlign: "center",
  },
  cultureLoadingDescription: {
    fontSize: 16,
    fontWeight: "600",
    color: "#2E7D32",
    textAlign: "center",
    lineHeight: 24,
  },
  cultureLoadingHint: {
    fontSize: 14,
    color: "#687076",
    textAlign: "center",
    lineHeight: 21,
  },
  emptyContainer: {
    marginTop: 40,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 16,
    color: "#687076",
    textAlign: "center",
  },
  retiredFallbackNotice: {
    marginTop: 16,
    marginBottom: 8,
    padding: 14,
    borderRadius: 12,
    backgroundColor: "#FFF7ED",
    borderWidth: 1,
    borderColor: "#FDBA74",
  },
  retiredFallbackTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#9A3412",
    marginBottom: 4,
  },
  retiredFallbackText: {
    fontSize: 13,
    lineHeight: 19,
    color: "#7C2D12",
  },
  regulatoryControls: {
    marginTop: 12,
    gap: 8,
  },
  historicalButton: {
    borderWidth: 1,
    borderColor: "#94A3B8",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: "#FFFFFF",
  },
  historicalButtonText: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "600",
    color: "#475569",
    textAlign: "center",
  },
  regulatorySection: {
    marginBottom: 18,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: "#CBD5E1",
  },
  regulatorySectionTitle: {
    fontSize: 17,
    lineHeight: 23,
    fontWeight: "700",
    color: "#166534",
    marginBottom: 10,
  },
  regulatorySectionTitleStock: { color: "#9A3412" },
  regulatorySectionTitleHistorical: { color: "#475569" },
  regulatorySectionHint: {
    color: "#475569",
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 12,
  },
  resultSourceState: {
    fontSize: 12,
    lineHeight: 18,
    color: "#687076",
    marginTop: 8,
  },
  regulatoryBanner: {
    marginTop: 8,
    borderRadius: 8,
    padding: 10,
    backgroundColor: "#FFF7ED",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
  },
  regulatoryBannerText: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "600",
    color: "#92400E",
    flex: 1,
  },
  helpHint: {
    fontSize: 12,
    color: "#687076",
    fontStyle: "italic",
    marginBottom: 10,
    textAlign: "center",
  },
  resultsCount: {
    fontSize: 14,
    color: "#687076",
    marginBottom: 12,
    flex: 1,
    flexWrap: "wrap",
  },
  showMoreButton: {
    backgroundColor: "#FFFFFF",
    borderColor: "#2E7D32",
    borderWidth: 1.5,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 16,
    marginTop: 4,
    marginBottom: 10,
    alignItems: "center",
  },
  showMoreButtonText: {
    color: "#2E7D32",
    fontSize: 14,
    fontWeight: "700",
  },
  resultCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    padding: 16,
    marginBottom: 10,
    flexDirection: "column",
  },
  resultCardInStock: {
    borderWidth: 1,
    borderColor: "#86EFAC",
    backgroundColor: "#F0FDF4",
  },
  resultTitleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  resultBadges: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  resultTitleContainer: {
    flex: 1,
  },
  stockBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#DCFCE7",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 5,
    flexShrink: 0,
  },
  stockBadgeText: {
    color: "#15803D",
    fontSize: 11,
    fontWeight: "700",
  },
  beeBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FEF3C7",
    borderWidth: 1,
    borderColor: "#F59E0B",
  },
  beeBadgeFlowering: {
    backgroundColor: "#FEE2E2",
    borderColor: "#DC2626",
  },
  beeBadgePresence: {
    backgroundColor: "#FFEDD5",
    borderColor: "#EA580C",
  },
  beeBadgeText: {
    fontSize: 16,
    lineHeight: 19,
  },
  resultBottomRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginTop: 6,
  },
  resultCardContent: {
    flex: 1,
    minWidth: 0,
    marginRight: 12,
    flexDirection: "column",
  },
  resultName: {
    fontSize: 16,
    fontWeight: "600",
    color: "#1A1A1A",
  },
  resultSecondary: {
    fontSize: 12,
    color: "#0a7ea5",
    fontStyle: "italic",
    marginTop: 2,
  },
  resultAMM: {
    fontSize: 13,
    color: "#687076",
    marginTop: 2,
    flexShrink: 1,
  },
  resultInfo: {
    fontSize: 12,
    color: "#9BA1A6",
    marginTop: 2,
  },
  badge: {
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "48%",
  },
  badgeText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "bold",
    flexShrink: 1,
    textAlign: "center",
  },
  emergencyResultsSection: {
    marginTop: 22,
    marginBottom: 10,
  },
  emergencyResultsHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  emergencyResultsTitle: {
    fontSize: 17,
    fontWeight: "bold",
    color: "#1D4ED8",
    flex: 1,
  },
  emergencyResultsCount: {
    fontSize: 12,
    fontWeight: "700",
    color: "#1D4ED8",
  },
  emergencyResultsHint: {
    fontSize: 12,
    color: "#475569",
    lineHeight: 18,
    marginTop: 5,
    marginBottom: 10,
  },
  emergencyResultCard: {
    backgroundColor: "#EFF6FF",
    borderRadius: 12,
    padding: 15,
    marginBottom: 9,
    borderWidth: 1,
    borderColor: "#BFDBFE",
  },
  emergencyResultInStock: {
    borderColor: "#22C55E",
    borderWidth: 2,
    backgroundColor: "#F0FDF4",
  },
  emergencyResultTopRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  emergencyResultName: {
    color: "#1E3A8A",
    fontSize: 16,
    fontWeight: "700",
    flex: 1,
  },
  emergencyValidityBadge: {
    backgroundColor: "#DBEAFE",
    borderRadius: 7,
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  emergencyValidityText: {
    color: "#1D4ED8",
    fontSize: 10,
    fontWeight: "700",
  },
  emergencyResultAmm: {
    color: "#475569",
    fontSize: 12,
    marginTop: 5,
  },
  emergencyResultLabel: {
    color: "#334155",
    fontSize: 13,
    lineHeight: 19,
    marginTop: 4,
  },
  emergencyResultLink: {
    color: "#1D4ED8",
    fontSize: 13,
    fontWeight: "700",
    marginTop: 10,
  },
  hintCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    padding: 24,
    marginTop: 32,
    alignItems: "center",
  },
  hintText: {
    fontSize: 16,
    color: "#687076",
    textAlign: "center",
    lineHeight: 24,
  },
});
