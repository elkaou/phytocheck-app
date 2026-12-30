import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text } from "react-native";

import { useSharedStock } from "@/lib/shared-stock-context";
import { describeSync } from "@/lib/shared-stock-messages";

export const SYNC_ICONS = {
  ok: { name: "check-circle", color: "#15803D" },
  waiting: { name: "sync", color: "#92400E" },
  paused: { name: "pause-circle-filled", color: "#B42318" },
} as const;

/** Rappel discret en tête du stock ; rien si le stock n'est pas partagé. */
export function SharedStockBanner() {
  const router = useRouter();
  const { shared, offline } = useSharedStock();
  if (!shared) return null;
  const sync = describeSync(shared, offline);
  const icon = SYNC_ICONS[sync.tone];
  return (
    <Pressable
      style={({ pressed }) => [styles.banner, pressed && { opacity: 0.6 }]}
      onPress={() => router.push("/shared-stock")}
      accessibilityRole="button"
      accessibilityLabel={`Stock partagé ${shared.stockName}, ${sync.label}`}
    >
      <MaterialIcons name="group" size={18} color="#0a7ea5" />
      <Text style={styles.text} numberOfLines={sync.tone === "ok" ? 1 : 2}>
        {["Partagé", shared.stockName, sync.tone !== "ok" && sync.label].filter(Boolean).join(" · ")}
      </Text>
      <MaterialIcons name={icon.name} size={18} color={icon.color} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, marginBottom: 8, paddingHorizontal: 4 },
  text: { flexShrink: 1, fontSize: 14, color: "#38464D" },
});
