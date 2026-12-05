import React, { useState, useMemo, useEffect, useCallback } from "react";
import {
  Modal,
  View,
  Text,
  Pressable,
  FlatList,
  StyleSheet,
  TextInput,
  ScrollView,
  Alert,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { ProductUsage } from "@/lib/data-context";
import { CULTURE_ALIASES, normalizeCultureName } from "@/lib/culture-aliases";
import { createEphyCultureMatcher } from "@/lib/culture-usage-scope";
import { isClosedShelterOnlyUsage } from "@/lib/product-usages";
import type { Product } from "@/lib/product-service";
import { getUsageRegulatoryStatus } from "@/lib/usage-regulatory";
import { useRegulatoryDate } from "@/lib/use-regulatory-date";
import { UsageRegulatoryNotice } from "@/components/usage-regulatory-notice";
import { ClosedShelterBadge } from "@/components/closed-shelter-icon";
import { getBeeWarningForConditions, getBeeWarningLabel } from "@/lib/bee-restrictions";

type UsageListRow =
  | { kind: "header"; key: string; title: string }
  | { kind: "usage"; key: string; usage: ProductUsage };

interface UsagesModalProps {
  visible: boolean;
  productName: string;
  usages: ProductUsage[];
  product?: Product;
  mode?: "authorized" | "stock";
  onClose: () => void;
  /** Culture pré-sélectionnée depuis la recherche par culture */
  initialCulture?: string;
}

export function UsagesModal({
  visible,
  productName,
  usages,
  onClose,
  initialCulture,
  product,
  mode = "stock",
}: UsagesModalProps) {
  const [search, setSearch] = useState("");
  const [selectedCible, setSelectedCible] = useState<string | null>(null);
  const today = useRegulatoryDate();

  useEffect(() => {
    if (visible) {
      setSearch("");
      setSelectedCible(null);
    }
  }, [visible, initialCulture, mode]);

  const statuses = useMemo(
    () => new Map(usages.map((usage) => [usage, getUsageRegulatoryStatus(usage, today, product)])),
    [usages, today, product],
  );

  // Usages filtrés par la culture initiale (si fournie)
  // Même portée directionnelle et mêmes restrictions que dans la recherche.
  const cultureFilteredUsages = useMemo(() => {
    const visibleUsages = mode === "authorized"
      ? usages.filter((usage) => statuses.get(usage) === "authorized")
      : usages;
    if (!initialCulture) return visibleUsages;
    const matcher = createEphyCultureMatcher(initialCulture);
    return visibleUsages.filter(matcher.matches);
  }, [usages, initialCulture, mode, statuses]);

  // Liste des cibles disponibles pour les usages de la culture filtrée
  const availableCibles = useMemo(() => {
    const cibles = new Set<string>();
    cultureFilteredUsages.forEach((u) => {
      if (u.cible) cibles.add(u.cible);
    });
    return Array.from(cibles).sort((a, b) => a.localeCompare(b, "fr"));
  }, [cultureFilteredUsages]);

  // Filtrage final : culture + cible sélectionnée + recherche texte
  const filtered = useMemo(() => {
    let list = cultureFilteredUsages;

    // Filtre par cible sélectionnée
    if (selectedCible) {
      list = list.filter((u) => u.cible === selectedCible);
    }

    // Filtre texte libre
    // Si la saisie correspond à une culture connue, on cherche aussi ses alias génériques
    // Ex: taper "Blé" affiche aussi les usages sur "Céréales à paille"
    if (search.trim()) {
      const q = normalizeCultureName(search);
      const cultureMatchers = Object.keys(CULTURE_ALIASES)
        .filter((key) => normalizeCultureName(key).includes(q))
        .map(createEphyCultureMatcher);
      cultureMatchers.push(createEphyCultureMatcher(search));
      list = list.filter(
        (u) =>
          normalizeCultureName(u.culture).includes(q) ||
          cultureMatchers.some((matcher) => matcher.matches(u)) ||
          normalizeCultureName(u.cible ?? "").includes(q) ||
          normalizeCultureName(u.application ?? "").includes(q),
      );
    }

    return list;
  }, [cultureFilteredUsages, selectedCible, search]);

  const rows = useMemo<UsageListRow[]>(() => {
    const groups = [
      { key: "authorized", title: "Usages autorisés", accepts: (status: string) => status === "authorized" },
      { key: "withdrawn", title: "Usages retirés — délais de stock", accepts: (status: string) => status.startsWith("withdrawn_") },
      { key: "unknown", title: "Usages à vérifier — statut ou délai non disponible", accepts: (status: string) => status === "unknown" },
    ];
    return groups.flatMap((group) => {
      const groupUsages = filtered.filter((usage) => group.accepts(statuses.get(usage) ?? "unknown"));
      if (!groupUsages.length) return [];
      return [
        { kind: "header" as const, key: group.key, title: `${group.title} (${groupUsages.length})` },
        ...groupUsages.map((usage, index) => ({
          kind: "usage" as const,
          key: `${group.key}-${usage.usage_id ?? usage.usage_key ?? usage.usage ?? usage.culture}-${index}`,
          usage,
        })),
      ];
    });
  }, [filtered, statuses]);

  const renderItem = useCallback(({ item: row }: { item: UsageListRow }) => {
    if (row.kind === "header") return <Text style={styles.sectionTitle}>{row.title}</Text>;
    const item = row.usage;
    const beeWarning = getBeeWarningForConditions([item.condition]);
    return (
    <View style={styles.usageCard}>
      {/* Culture + cible */}
      <View style={styles.usageHeader}>
        <Text style={styles.cultureName}>{item.culture}</Text>
        {item.cible ? (
          <View style={styles.cibleBadge}>
            <Text style={styles.cibleText}>{item.cible}</Text>
          </View>
        ) : null}
      </View>

      {/* Mode d'application */}
      {item.application ? (
        <Text style={styles.applicationText}>{item.application}</Text>
      ) : null}

      {/* Détails : dose, DAR, nb applications, ZNT */}
      <View style={styles.detailsRow}>
        {item.dose && item.unite ? (
          <View style={styles.detailChip}>
            <Text style={styles.detailLabel}>Dose</Text>
            <Text style={styles.detailValue}>
              {item.dose} {item.unite}
            </Text>
          </View>
        ) : null}
        {item.dar ? (
          <View style={styles.detailChip}>
            <Text style={styles.detailLabel}>DAR</Text>
            <Text style={styles.detailValue}>{item.dar} j</Text>
          </View>
        ) : null}
        {item.dar_bbch ? (
          <View style={styles.detailChip}>
            <Text style={styles.detailLabel}>DAR en stade</Text>
            <Text style={styles.detailValue}>BBCH {item.dar_bbch}</Text>
          </View>
        ) : null}
        {item.stade_cultural_min_bbch || item.stade_cultural_max_bbch ? (
          <View style={styles.detailChip}>
            <Text style={styles.detailLabel}>Stades d’application</Text>
            <Text style={styles.detailValue}>
              BBCH {item.stade_cultural_min_bbch || "—"} à {item.stade_cultural_max_bbch || "—"}
            </Text>
          </View>
        ) : null}
        {item.intervalle_min_appli ? (
          <View style={styles.detailChip}>
            <Text style={styles.detailLabel}>Intervalle min.</Text>
            <Text style={styles.detailValue}>{item.intervalle_min_appli} j</Text>
          </View>
        ) : null}
        {item.nb_max_appli ? (
          <View style={styles.detailChip}>
            <Text style={styles.detailLabel}>Max appli.</Text>
            <Text style={styles.detailValue}>{item.nb_max_appli}</Text>
          </View>
        ) : null}
        {item.znt_aqua ? (
          <View style={[styles.detailChip, styles.zntChip]}>
            <Text style={styles.detailLabel}>ZNT</Text>
            <Text style={[styles.detailValue, { color: "#0a7ea5" }]}>
              {item.znt_aqua} m
            </Text>
          </View>
        ) : null}
      </View>

      {/* Conditions d'emploi */}
      {item.condition ? (
        <Text style={styles.conditionText}>{item.condition}</Text>
      ) : null}

      <View style={styles.restrictionBadges}>
        {beeWarning ? (
          <Pressable
            style={({ pressed }) => [styles.beeBadge,
              beeWarning === "restricted-during-flowering" && styles.beeBadgeFlowering,
              beeWarning === "restricted-in-presence-of-bees" && styles.beeBadgePresence,
              pressed && { opacity: 0.65 }]}
            onPress={() => Alert.alert("Logo Abeille", `${getBeeWarningLabel(beeWarning)}. Consultez l’étiquette et les conditions d’emploi officielles.`)}
            accessibilityRole="button"
            accessibilityLabel={`Avertissement abeilles : ${getBeeWarningLabel(beeWarning)}`}
            accessibilityHint="Touchez pour afficher l’explication du logo Abeille"
          >
            <Text style={styles.beeBadgeText}>🐝</Text>
          </Pressable>
        ) : null}
        {isClosedShelterOnlyUsage(item) ? <ClosedShelterBadge /> : null}
      </View>
      <UsageRegulatoryNotice usage={item} today={today} product={product} />
    </View>
    );
  }, [today, product]);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={styles.container}>
        <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1 }}>
          {/* Header */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {mode === "authorized" ? "Usages autorisés" : "Usages et délais de stock"}
              </Text>
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {productName}
                {initialCulture ? ` · ${initialCulture}` : ""}
              </Text>
            </View>
            <Pressable
              style={({ pressed }) => [
                styles.closeButton,
                pressed && { opacity: 0.6 },
              ]}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Fermer les usages"
            >
              <IconSymbol name="xmark.circle.fill" size={28} color="#687076" />
            </Pressable>
          </View>

          {/* Chips de filtre par cible (si plusieurs cibles disponibles) */}
          {availableCibles.length > 1 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.ciblesScroll}
              contentContainerStyle={styles.ciblesContent}
            >
              <Pressable
                style={[
                  styles.cibleChip,
                  selectedCible === null && styles.cibleChipActive,
                ]}
                onPress={() => setSelectedCible(null)}
              >
                <Text
                  style={[
                    styles.cibleChipText,
                    selectedCible === null && styles.cibleChipTextActive,
                  ]}
                >
                  Toutes
                </Text>
              </Pressable>
              {availableCibles.map((cible) => (
                <Pressable
                  key={cible}
                  style={[
                    styles.cibleChip,
                    selectedCible === cible && styles.cibleChipActive,
                  ]}
                  onPress={() =>
                    setSelectedCible(selectedCible === cible ? null : cible)
                  }
                >
                  <Text
                    style={[
                      styles.cibleChipText,
                      selectedCible === cible && styles.cibleChipTextActive,
                    ]}
                  >
                    {cible}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )}

          {/* Barre de recherche texte */}
          <View style={styles.searchBar}>
            <IconSymbol name="magnifyingglass" size={18} color="#687076" />
            <TextInput
              style={styles.searchInput}
              placeholder="Filtrer par culture ou cible..."
              placeholderTextColor="#9BA1A6"
              value={search}
              onChangeText={setSearch}
              returnKeyType="search"
              clearButtonMode="while-editing"
            />
          </View>

          <Text style={styles.counter}>
            {filtered.length} usage{filtered.length > 1 ? "s" : ""}
            {search.trim() || selectedCible
              ? ` sur ${cultureFilteredUsages.length}`
              : ""}
          </Text>

          {/* Liste des usages */}
          {filtered.length === 0 ? (
            <View style={styles.emptyContainer}>
              <Text style={styles.emptyText}>Aucun usage trouvé</Text>
            </View>
          ) : (
            <FlatList
              data={rows}
              keyExtractor={(item) => item.key}
              renderItem={renderItem}
              extraData={today}
              contentContainerStyle={styles.listContent}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            />
          )}
        </SafeAreaView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F5F5F5",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 16,
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
    gap: 12,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: "#1A1A1A",
  },
  headerSubtitle: {
    fontSize: 13,
    color: "#687076",
    marginTop: 2,
  },
  closeButton: {
    padding: 4,
  },
  ciblesScroll: {
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
    height: 56,
  },
  ciblesContent: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
    flexDirection: "row",
    alignItems: "center",
  },
  cibleChip: {
    backgroundColor: "#F3F4F6",
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderWidth: 1.5,
    borderColor: "#E5E7EB",
    height: 36,
    justifyContent: "center",
    alignItems: "center",
  },
  cibleChipActive: {
    backgroundColor: "#0a7ea5",
    borderColor: "#0a7ea5",
  },
  cibleChipText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#374151",
    lineHeight: 18,
    includeFontPadding: false,
  },
  cibleChipTextActive: {
    color: "#FFFFFF",
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    borderWidth: 1,
    borderColor: "#E5E7EB",
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    color: "#1A1A1A",
    padding: 0,
  },
  counter: {
    fontSize: 13,
    color: "#687076",
    marginHorizontal: 20,
    marginTop: 8,
    marginBottom: 4,
  },
  listContent: {
    paddingHorizontal: 16,
    paddingBottom: 40,
    paddingTop: 8,
    gap: 10,
  },
  sectionTitle: {
    color: "#334155",
    fontSize: 14,
    lineHeight: 21,
    fontWeight: "700",
    marginTop: 10,
  },
  restrictionBadges: { flexDirection: "row", alignItems: "center", gap: 8 },
  beeBadge: { backgroundColor: "#FFF7ED", borderColor: "#FDBA74", borderWidth: 1, borderRadius: 8, padding: 7 },
  beeBadgeFlowering: { backgroundColor: "#FEF2F2", borderColor: "#FCA5A5" },
  beeBadgePresence: { backgroundColor: "#FFF1F2", borderColor: "#FDA4AF" },
  beeBadgeText: { fontSize: 17, lineHeight: 22 },
  emptyContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyText: {
    fontSize: 16,
    color: "#687076",
  },
  usageCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    padding: 16,
    gap: 8,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  usageHeader: {
    flexDirection: "column",
    gap: 6,
  },
  cultureName: {
    fontSize: 16,
    fontWeight: "700",
    color: "#1A1A1A",
    flexShrink: 1,
  },
  cibleBadge: {
    backgroundColor: "#EFF6FF",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  cibleText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#1D4ED8",
    flexShrink: 1,
    flexWrap: "wrap",
  },
  applicationText: {
    fontSize: 13,
    color: "#687076",
    fontStyle: "italic",
  },
  detailsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  detailChip: {
    backgroundColor: "#F5F5F5",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignItems: "center",
  },
  zntChip: {
    backgroundColor: "#EFF6FF",
  },
  detailLabel: {
    fontSize: 10,
    fontWeight: "600",
    color: "#687076",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  detailValue: {
    fontSize: 14,
    fontWeight: "700",
    color: "#1A1A1A",
    marginTop: 1,
  },
  conditionText: {
    fontSize: 12,
    color: "#D97706",
    backgroundColor: "#FFFBEB",
    borderRadius: 8,
    padding: 8,
    lineHeight: 18,
  },
});
