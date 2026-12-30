import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, SectionList, StyleSheet, Switch, Text, View } from "react-native";

import { BackButton } from "@/components/back-button";
import { ScreenContainer } from "@/components/screen-container";
import { useApp } from "@/lib/app-context";
import { useData } from "@/lib/data-context";
import { useSharedStock } from "@/lib/shared-stock-context";
import {
  buildImportPreview,
  planImport,
  readRows,
  type ImportIgnored,
  type ImportMode,
  type ImportPlanLine,
  type ImportPreview,
} from "@/lib/stock-import";
import { pickImportFile } from "@/lib/stock-import-file";
import { FREE_STOCK_LIMIT, importIntoStock } from "@/lib/store";

const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? "s" : ""}`;
const formatQuantity = (value: number) => String(value).replace(".", ",");

type Row = { kind: "line"; line: ImportPlanLine } | { kind: "ignored"; item: ImportIgnored };

function LineRow({ line }: { line: ImportPlanLine }) {
  return (
    <View style={styles.row}>
      <View style={styles.rowContent}>
        <Text style={styles.rowTitle}>{line.secondaryName ?? line.product.nom}</Text>
        <Text style={styles.rowSubtitle}>AMM : {line.product.amm}</Text>
        {line.product.classification === "retire" ? <Text style={styles.retired}>Retiré, à vérifier</Text> : null}
        {line.note ? <Text style={styles.note}>{line.note}</Text> : null}
      </View>
      <Text style={styles.quantity}>
        {line.current !== null && line.current !== line.result ? `${formatQuantity(line.current)} → ` : ""}
        {formatQuantity(line.result)} {line.unit}
      </Text>
    </View>
  );
}

export default function ImportStockScreen() {
  const router = useRouter();
  const { stock, stockLimit, isPremium, refreshStock } = useApp();
  const { products, riskPhrases } = useData();
  const { shared } = useSharedStock();
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mode, setMode] = useState<ImportMode>("replace");
  const [includePacks, setIncludePacks] = useState(false);
  const [busy, setBusy] = useState(false);

  const plan = useMemo(
    () => preview && planImport(preview, stock, { mode, includePacks, stockLimit: shared ? Infinity : stockLimit }),
    [preview, stock, mode, includePacks, shared, stockLimit],
  );

  const chooseFile = async () => {
    setBusy(true);
    try {
      const file = await pickImportFile();
      if (file.status === "too_large") {
        Alert.alert("Fichier trop volumineux", "Choisissez un fichier de moins de 5 Mo.");
      } else if (file.status === "ok") {
        const rows = readRows(file.table);
        if (rows?.length) {
          setIncludePacks(false);
          setMode("replace");
          setPreview(buildImportPreview(rows, products, riskPhrases));
        } else {
          Alert.alert(
            "Fichier non reconnu",
            "Choisissez un inventaire au format CSV ou Excel, avec les colonnes Nom, Quantité, Unité et, si possible, AMM.",
          );
        }
      }
    } catch (error) {
      console.warn("Lecture du fichier impossible:", error);
      Alert.alert("Lecture impossible", "Ce fichier n’a pas pu être lu. Exportez-le de nouveau en CSV ou en Excel.");
    } finally {
      setBusy(false);
    }
  };

  const save = async (lines: ImportPlanLine[]) => {
    setBusy(true);
    try {
      const saved = await importIntoStock(lines);
      await refreshStock();
      if (saved) {
        Alert.alert("Import terminé", lines.length > 1 ? `${lines.length} produits importés.` : "1 produit importé.");
        router.dismissTo("/stock");
      } else {
        Alert.alert("Votre stock vient de changer", "L’aperçu a été mis à jour. Relisez-le, puis validez de nouveau.");
      }
    } catch {
      Alert.alert("Import impossible", "Rien n’a été modifié. Réessayez.");
    } finally {
      setBusy(false);
    }
  };

  const added = plan?.lines.filter((line) => line.current === null) ?? [];
  const existing = plan?.lines.filter((line) => line.current !== null) ?? [];
  const toRows = (lines: ImportPlanLine[]): Row[] => lines.map((line) => ({ kind: "line", line }));
  const sections = plan
    ? [
        { title: `Nouveaux produits (${added.length})`, data: toRows(added) },
        { title: `Déjà en stock (${existing.length})`, data: toRows(existing) },
        {
          title: `Non importés (${plan.ignored.length})`,
          data: plan.ignored.map((item): Row => ({ kind: "ignored", item })),
        },
      ].filter((section) => section.data.length > 0)
    : [];

  const chooseButton = (
    <Pressable
      style={({ pressed }) => [preview ? styles.linkButton : styles.button, pressed && { opacity: 0.8 }]}
      onPress={() => void chooseFile()}
      disabled={busy}
      accessibilityRole="button"
    >
      {busy && !preview ? <ActivityIndicator color="#FFFFFF" /> : null}
      <Text style={preview ? styles.linkText : styles.buttonText}>
        {preview ? "Choisir un autre fichier" : "Choisir un fichier"}
      </Text>
    </Pressable>
  );

  // L'ajout de plusieurs produits à un stock partagé reste réservé à Premium.
  const blocked = shared !== null && !isPremium;

  return (
    <ScreenContainer containerClassName="bg-primary" edges={["top", "left", "right", "bottom"]}>
      <View style={styles.header}>
        <BackButton />
        <Text style={styles.headerTitle}>Importer un stock</Text>
      </View>

      {blocked ? (
        <View style={[styles.list, styles.content]}>
          <View style={styles.card}>
            <Text style={styles.cardText}>
              Importer plusieurs produits dans un stock partagé est disponible avec l’offre Premium. Le responsable peut
              le faire depuis son téléphone.
            </Text>
          </View>
        </View>
      ) : !preview || !plan ? (
        <View style={[styles.list, styles.content]}>
          <View style={styles.card}>
            <Text style={styles.cardText}>
              Reprenez l’inventaire exporté depuis PhytoCheck ou un autre logiciel, par exemple Smag, au format CSV ou
              Excel.
            </Text>
            <Text style={styles.cardText}>
              Vous verrez un aperçu avant tout enregistrement. Le fichier est lu sur votre téléphone.
            </Text>
            {chooseButton}
          </View>
        </View>
      ) : (
        <>
          <SectionList
            style={styles.list}
            contentContainerStyle={styles.content}
            sections={sections}
            keyExtractor={(row, index) => (row.kind === "line" ? row.line.product.amm : `${row.item.label}-${index}`)}
            stickySectionHeadersEnabled={false}
            initialNumToRender={15}
            ListHeaderComponent={
              <View style={styles.options}>
                {existing.length > 0 ? (
                  <View style={styles.card}>
                    <Text style={styles.rowTitle}>Pour les produits déjà en stock</Text>
                    {(
                      [
                        ["replace", "Remplacer la quantité", "Le fichier donne le stock réel"],
                        ["add", "Ajouter à la quantité", "Le fichier contient une livraison"],
                      ] as const
                    ).map(([value, title, detail]) => (
                      <Pressable
                        key={value}
                        style={styles.choice}
                        onPress={() => setMode(value)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: mode === value }}
                      >
                        <MaterialIcons
                          name={mode === value ? "radio-button-checked" : "radio-button-unchecked"}
                          size={24}
                          color="#0a7ea5"
                        />
                        <View style={styles.rowContent}>
                          <Text style={styles.choiceTitle}>{title}</Text>
                          <Text style={styles.rowSubtitle}>{detail}</Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
                {preview.packs.length > 0 ? (
                  <View style={styles.card}>
                    <View style={styles.packHeader}>
                      <Text style={[styles.rowTitle, styles.rowContent]}>
                        Décomposer {preview.packs.length > 1 ? `les ${preview.packs.length} packs` : "le pack"}
                      </Text>
                      <Switch
                        value={includePacks}
                        onValueChange={setIncludePacks}
                        accessibilityLabel="Décomposer les packs"
                      />
                    </View>
                    {preview.packs.map((pack, index) => (
                      <View key={index}>
                        <Text style={styles.choiceTitle}>{pack.label}</Text>
                        <Text style={styles.rowSubtitle}>{pack.detail}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                {plan.overLimit > 0 ? (
                  <View style={styles.limitCard}>
                    <Text style={styles.limitText}>
                      La version gratuite permet {FREE_STOCK_LIMIT} produits en stock :{" "}
                      {plan.overLimit > 1
                        ? `${plan.overLimit} produits du fichier ne seront pas importés`
                        : "1 produit du fichier ne sera pas importé"}
                      .
                    </Text>
                    <Pressable
                      style={styles.linkButton}
                      onPress={() => router.push("/premium")}
                      accessibilityRole="button"
                    >
                      <Text style={styles.linkText}>Voir Premium</Text>
                    </Pressable>
                  </View>
                ) : null}
                {chooseButton}
              </View>
            }
            renderSectionHeader={({ section }) => <Text style={styles.sectionTitle}>{section.title}</Text>}
            renderItem={({ item }) =>
              item.kind === "line" ? (
                <LineRow line={item.line} />
              ) : (
                <View style={styles.row}>
                  <View style={styles.rowContent}>
                    <Text style={styles.rowTitle}>{item.item.label}</Text>
                    <Text style={styles.rowSubtitle}>{item.item.reason}</Text>
                  </View>
                </View>
              )
            }
          />
          <View style={styles.footer}>
            <Pressable
              style={({ pressed }) => [
                styles.button,
                plan.lines.length === 0 && { opacity: 0.45 },
                pressed && { opacity: 0.8 },
              ]}
              onPress={() => void save(plan.lines)}
              disabled={busy || plan.lines.length === 0}
              accessibilityRole="button"
            >
              {busy ? <ActivityIndicator color="#FFFFFF" /> : null}
              <Text style={styles.buttonText}>
                {plan.lines.length > 0 ? `Importer ${plural(plan.lines.length, "produit")}` : "Aucun produit à importer"}
              </Text>
            </Pressable>
          </View>
        </>
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: { backgroundColor: "#0a7ea5", paddingHorizontal: 24, paddingTop: 8, paddingBottom: 20 },
  headerTitle: { fontSize: 30, fontWeight: "bold", color: "#FFFFFF" },
  list: { flex: 1, backgroundColor: "#F5F5F5" },
  content: { padding: 20, paddingBottom: 32 },
  options: { gap: 16 },
  card: { backgroundColor: "#FFFFFF", borderRadius: 16, padding: 16, gap: 14 },
  cardText: { fontSize: 16, lineHeight: 24, color: "#38464D" },
  button: {
    minHeight: 52,
    borderRadius: 26,
    paddingHorizontal: 20,
    backgroundColor: "#0a7ea5",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  buttonText: { fontSize: 17, fontWeight: "600", color: "#FFFFFF" },
  linkButton: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  linkText: { fontSize: 16, fontWeight: "600", color: "#0a7ea5" },
  choice: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  choiceTitle: { fontSize: 15, fontWeight: "500", color: "#11181C" },
  packHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
  limitCard: { backgroundColor: "#FEF3E2", borderRadius: 16, padding: 16, paddingBottom: 6 },
  limitText: { fontSize: 15, lineHeight: 22, color: "#7A2E0E" },
  sectionTitle: { fontSize: 18, fontWeight: "700", color: "#11181C", marginTop: 24, marginBottom: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    padding: 14,
    marginBottom: 8,
  },
  rowContent: { flex: 1 },
  rowTitle: { fontSize: 16, fontWeight: "600", color: "#11181C" },
  rowSubtitle: { fontSize: 14, lineHeight: 20, color: "#56636A", marginTop: 2 },
  retired: { fontSize: 14, fontWeight: "600", color: "#B42318", marginTop: 2 },
  note: { fontSize: 14, lineHeight: 20, color: "#92400E", marginTop: 2 },
  quantity: { fontSize: 16, fontWeight: "600", color: "#0B6480" },
  footer: { backgroundColor: "#FFFFFF", padding: 16, borderTopWidth: 1, borderTopColor: "#E8ECEE" },
});
