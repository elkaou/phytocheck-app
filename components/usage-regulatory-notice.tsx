import { Alert, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import type { ProductUsage } from "@/lib/data-context";
import type { Product } from "@/lib/product-service";
import {
  formatRegulatoryDate,
  getUsageRegulatoryLabel,
  getUsageRegulatoryStatus,
  isUsageStockUsable,
} from "@/lib/usage-regulatory";

interface UsageRegulatoryNoticeProps {
  usage: ProductUsage;
  today: string;
  product?: Product;
}

export function UsageRegulatoryNotice({ usage, today, product }: UsageRegulatoryNoticeProps) {
  const status = getUsageRegulatoryStatus(usage, today, product);
  const label = status === "unknown"
    ? "Délai non disponible — vérifier la décision ANSES"
    : getUsageRegulatoryLabel(usage, today, product);
  const tone = status === "authorized"
    ? styles.authorized
    : isUsageStockUsable(status)
      ? styles.stockUsable
      : status === "withdrawn_expired" || status === "withdrawn_no_grace"
        ? styles.expired
        : styles.unknown;
  const sourceUrl = usage.source_url?.trim();
  const hasSource = Boolean(sourceUrl && /^https?:\/\//i.test(sourceUrl));
  const openSource = () => {
    if (!sourceUrl || !hasSource) return;
    void Linking.openURL(sourceUrl).catch(() => {
      Alert.alert("Lien indisponible", "La source officielle ne peut pas être ouverte pour le moment.");
    });
  };

  return (
    <View style={styles.notice}>
      <Text style={[styles.status, tone]}>{label}</Text>
      <View style={styles.dateRow}>
        <Text style={styles.dateLabel}>Retrait de l’usage</Text>
        <Text style={styles.dateValue}>{formatRegulatoryDate(usage.date_retrait_usage)}</Text>
      </View>
      <View style={styles.dateRow}>
        <Text style={styles.dateLabel}>Fin de distribution</Text>
        <Text style={styles.dateValue}>{formatRegulatoryDate(usage.date_fin_distribution)}</Text>
      </View>
      <View style={styles.dateRow}>
        <Text style={styles.dateLabel}>Fin d’utilisation (incluse)</Text>
        <Text style={styles.dateValue}>{formatRegulatoryDate(usage.date_fin_utilisation)}</Text>
      </View>
      {usage.source_decision ? <Text style={styles.decision}>{usage.source_decision}</Text> : null}
      {hasSource ? (
        <Pressable
          onPress={openSource}
          style={({ pressed }) => [styles.sourceLink, pressed && styles.pressed]}
          accessibilityRole="link"
          accessibilityLabel="Consulter la source officielle E-Phy ou ANSES pour cet usage"
        >
          <Text style={styles.sourceLinkText}>Consulter la source officielle E‑Phy / ANSES</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { gap: 6, borderTopWidth: 1, borderTopColor: "#E5E7EB", paddingTop: 10 },
  status: { fontSize: 13, lineHeight: 19, fontWeight: "700", borderRadius: 8, padding: 8 },
  authorized: { color: "#166534", backgroundColor: "#F0FDF4" },
  stockUsable: { color: "#B45309", backgroundColor: "#FFF7ED" },
  expired: { color: "#B91C1C", backgroundColor: "#FEF2F2" },
  unknown: { color: "#475569", backgroundColor: "#F1F5F9" },
  dateRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 4 },
  dateLabel: { fontSize: 12, lineHeight: 18, color: "#64748B" },
  dateValue: { fontSize: 12, lineHeight: 18, color: "#334155", fontWeight: "600" },
  decision: { color: "#475569", fontSize: 12, lineHeight: 18 },
  sourceLink: { paddingVertical: 6, alignSelf: "flex-start" },
  sourceLinkText: { color: "#1D4ED8", fontSize: 13, lineHeight: 19, textDecorationLine: "underline" },
  pressed: { opacity: 0.65 },
});
