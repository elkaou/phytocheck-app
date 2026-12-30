import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text } from "react-native";

/** Retour en tête des pages ouvertes par-dessus les onglets (fond bleu). */
export function BackButton() {
  const router = useRouter();
  return (
    <Pressable
      onPress={() => (router.canGoBack() ? router.back() : router.replace("/settings"))}
      style={({ pressed }) => [styles.button, pressed && { opacity: 0.65 }]}
      accessibilityRole="button"
      accessibilityLabel="Retour"
    >
      <MaterialIcons name="arrow-back" size={24} color="#FFFFFF" />
      <Text style={styles.text}>Retour</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    minHeight: 44,
    paddingRight: 16,
  },
  text: { color: "#FFFFFF", fontSize: 16, fontWeight: "500" },
});
