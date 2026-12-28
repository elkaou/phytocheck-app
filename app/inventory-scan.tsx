import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useCameraPermissions } from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import * as FileSystem from "expo-file-system/legacy";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";

import { QuantityModal } from "@/components/quantity-modal";
import { InventoryManualCorrectionModal } from "@/components/inventory-manual-correction-modal";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { useApp } from "@/lib/app-context";
import { useData } from "@/lib/data-context";
import {
  resolveInventoryDetections,
  ResolvedInventoryDetection,
} from "@/lib/inventory-stock-resolution";
import { getInventoryRegulatoryStatus } from "@/lib/inventory-regulatory-status";
import { formatStockQuantity } from "@/lib/quantity";
import { getProductQuantityUnit } from "@/lib/product-quantity-unit";
import {
  getBeeWarningForAmm,
  getBeeWarningForConditions,
  getBeeWarningLabel,
  type BeeWarningLevel,
} from "@/lib/bee-restrictions";
import type { ClassifiedProduct } from "@/lib/product-service";
import {
  applyManualInventoryCorrection,
  countAutomaticInventorySearches,
} from "@/lib/inventory-scan-utils";
import { trpc } from "@/lib/trpc";
import { getPremiumProof } from "@/lib/premium-proof";
import { PHOTO_PREMIUM_REQUIRED, PHOTO_QUOTA_EXCEEDED } from "@/shared/premium";

export default function InventoryScanScreen() {
  const router = useRouter();
  const {
    performSearch,
    addProductToStock,
    updateProductQuantity,
    stock,
    remainingSearches,
    isPremium,
  } = useApp();
  const { products, riskPhrases, usages, emergencyAuthorizations } = useData();
  const [permission, requestPermission] = useCameraPermissions();
  const analyzeMutation = trpc.analyzeInventoryPhoto.useMutation();

  const [isProcessing, setIsProcessing] = useState(false);
  const [statusText, setStatusText] = useState("Préparation de la photo...");
  const [detections, setDetections] = useState<ResolvedInventoryDetection[]>(
    [],
  );
  const [selectedDetection, setSelectedDetection] =
    useState<ResolvedInventoryDetection | null>(null);
  const [manualCorrectionDetection, setManualCorrectionDetection] =
    useState<ResolvedInventoryDetection | null>(null);
  const [addedContainers, setAddedContainers] = useState<number[]>([]);
  const [expandedAmbiguousContainers, setExpandedAmbiguousContainers] =
    useState<number[]>([]);

  const resolvedCount = useMemo(
    () => detections.filter((detection) => detection.product).length,
    [detections],
  );

  const automaticSearchCount = useMemo(
    () => countAutomaticInventorySearches(detections),
    [detections],
  );

  const processImage = useCallback(
    async (uri: string) => {
      if (!isPremium) {
        Alert.alert(
          "Fonction Premium",
          "L’ajout multiple de produits par photo est réservé à l’offre Premium. Ajoutez gratuitement les produits un par un depuis leurs fiches.",
          [
            { text: "Plus tard", style: "cancel" },
            {
              text: "Voir Premium",
              onPress: () => router.replace("/premium" as never),
            },
          ],
        );
        return;
      }

      setIsProcessing(true);
      setStatusText("Optimisation de la photo du local...");
      try {
        // Une définition supérieure au scan d'une étiquette seule permet de lire
        // plusieurs bidons, tout en limitant la taille transférée au serveur.
        const compressed = await manipulateAsync(
          uri,
          [{ resize: { width: 1600 } }],
          { compress: 0.75, format: SaveFormat.JPEG },
        );
        const base64 = await FileSystem.readAsStringAsync(compressed.uri, {
          encoding: FileSystem.EncodingType.Base64,
        });

        setStatusText("Identification des bidons visibles...");
        const request = {
          imageUrl: `data:image/jpeg;base64,${base64}`,
          proof: getPremiumProof(),
        };
        let result = await analyzeMutation.mutateAsync(request);

        if (result.error === PHOTO_PREMIUM_REQUIRED || result.error === PHOTO_QUOTA_EXCEEDED) {
          const quotaReached = result.error === PHOTO_QUOTA_EXCEEDED;
          Alert.alert(
            quotaReached ? "Limite quotidienne atteinte" : "Abonnement non confirmé",
            quotaReached
              ? "Le nombre maximal d’analyses de photos est atteint pour aujourd’hui. Réessayez demain ou utilisez la recherche manuelle."
              : "Votre abonnement Premium n’a pas pu être vérifié. Ouvrez l’écran Premium, touchez « Restaurer mes achats », puis réessayez.",
          );
          return;
        }

        // Une réponse vide peut être un échec ponctuel du modèle ou du réseau,
        // et ne signifie pas forcément que la photo est floue. Une seule seconde
        // tentative évite de renvoyer immédiatement l’utilisateur vers la caméra.
        if (!result.success || result.data.containers.length === 0) {
          setStatusText("Nouvelle tentative de lecture de la photo...");
          result = await analyzeMutation.mutateAsync(request);
        }

        if (!result.success || result.data.containers.length === 0) {
          Alert.alert(
            "Lecture non concluante",
            "La reconnaissance automatique n’a pas abouti cette fois-ci. Cela ne signifie pas nécessairement que la photo est floue : réessayez ou utilisez la recherche manuelle.",
          );
          return;
        }

        setStatusText("Rapprochement avec la base réglementaire...");
        const resolved = resolveInventoryDetections(
          result.data.containers,
          products,
          riskPhrases,
          emergencyAuthorizations,
        );

        const searchCharge = countAutomaticInventorySearches(resolved);
        if (searchCharge > 0) {
          const canCharge = await performSearch(searchCharge);
          if (!canCharge) {
            Alert.alert(
              "Solde de recherches insuffisant",
              `Cette photo a identifié ${searchCharge} bidon${searchCharge > 1 ? "s" : ""} de façon certaine. Votre solde ne permet pas de les décompter tous. Passez à Premium pour poursuivre sans limite.`,
              [
                { text: "Annuler", style: "cancel" },
                {
                  text: "Voir Premium",
                  onPress: () => router.replace("/premium" as never),
                },
              ],
            );
            return;
          }
        }

        setDetections(resolved);
        setAddedContainers([]);
        setExpandedAmbiguousContainers([]);
      } catch (error: any) {
        const message = String(error?.message || error || "").toLowerCase();
        Alert.alert(
          message.includes("network") || message.includes("fetch")
            ? "Connexion requise"
            : "Erreur d’analyse",
          message.includes("network") || message.includes("fetch")
            ? "L’ajout multiple par photo nécessite une connexion internet. Vérifiez votre réseau puis réessayez."
            : "La photo n’a pas pu être analysée. Réessayez avec une image nette et bien éclairée.",
        );
      } finally {
        setIsProcessing(false);
      }
    },
    [
      analyzeMutation,
      emergencyAuthorizations,
      isPremium,
      performSearch,
      products,
      remainingSearches,
      riskPhrases,
      router,
    ],
  );

  const captureWithCamera = useCallback(async () => {
    if (!permission?.granted) {
      const requested = await requestPermission();
      if (!requested.granted) return;
    }

    const result = await ImagePicker.launchCameraAsync({
      quality: 0.9,
      exif: false,
      allowsEditing: false,
    });
    if (!result.canceled && result.assets[0]?.uri) {
      await processImage(result.assets[0].uri);
    }
  }, [permission?.granted, processImage, requestPermission]);

  const captureFromGallery = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.9,
      exif: false,
    });
    if (!result.canceled && result.assets[0]?.uri) {
      await processImage(result.assets[0].uri);
    }
  }, [processImage]);

  const confirmInventoryCapture = useCallback(
    (onConfirm: () => void) => {
      if (!isPremium) {
        Alert.alert(
          "Fonction Premium",
          "L’ajout multiple de produits par photo est réservé à l’offre Premium.",
          [
            { text: "Plus tard", style: "cancel" },
            {
              text: "Voir Premium",
              onPress: () => router.replace("/premium" as never),
            },
          ],
        );
        return;
      }

      onConfirm();
    },
    [isPremium, router],
  );

  const takePicture = useCallback(
    () => confirmInventoryCapture(() => void captureWithCamera()),
    [captureWithCamera, confirmInventoryCapture],
  );

  const pickFromGallery = useCallback(
    () => confirmInventoryCapture(() => void captureFromGallery()),
    [captureFromGallery, confirmInventoryCapture],
  );

  const completeAddition = useCallback(
    async (
      detection: ResolvedInventoryDetection,
      quantity: number,
      unit: "L" | "Kg",
    ) => {
      if (!detection.product) return;

      const existingStockItem = stock.find(
        (stockItem) => stockItem.amm === detection.product?.amm,
      );
      if (existingStockItem) {
        if (existingStockItem.unite !== unit) {
          Alert.alert(
            "Unités incompatibles",
            `« ${detection.stockDisplayName || detection.product.nom} » est enregistré en ${existingStockItem.unite}. Saisissez la quantité totale avec cette unité.`,
          );
          return;
        }

        const updated = await updateProductQuantity(
          detection.product.amm,
          quantity,
          detection.stockDisplayName,
        );
        if (!updated) {
          Alert.alert(
            "Erreur",
            "La quantité du produit n’a pas pu être enregistrée.",
          );
          return;
        }

        setAddedContainers((current) => [...current, detection.containerIndex]);
        return;
      }

      const result = await addProductToStock(
        detection.product,
        quantity,
        unit,
        detection.stockDisplayName,
      );

      if (result === "limit") {
        Alert.alert(
          "Limite de stock atteinte",
          "La version gratuite est limitée à 50 produits en stock. Passez à Premium pour un stock illimité.",
          [
            { text: "Annuler" },
            {
              text: "Voir Premium",
              onPress: () => router.push("/premium" as never),
            },
          ],
        );
        return;
      }
      if (result === "error") {
        Alert.alert("Erreur", "Le produit n’a pas pu être ajouté au stock.");
        return;
      }

      if (result === "unit_mismatch") {
        Alert.alert(
          "Unités incompatibles",
          "Ce produit est déjà enregistré avec une autre unité. Modifiez d’abord la quantité existante dans l’onglet Stock, puis recommencez l’ajout.",
        );
        return;
      }

      setAddedContainers((current) => [...current, detection.containerIndex]);
    },
    [addProductToStock, router, stock, updateProductQuantity],
  );

  const addSelectedProduct = useCallback(
    (quantity: number, unit: "L" | "Kg") => {
      const detection = selectedDetection;
      if (!detection?.product) return;

      // La quantité saisie représente toujours le total réellement présent dans le stock.
      setSelectedDetection(null);
      void completeAddition(detection, quantity, unit);
    },
    [completeAddition, selectedDetection],
  );

  const applyManualCorrection = useCallback(
    (product: ClassifiedProduct) => {
      const detection = manualCorrectionDetection;
      if (!detection) return;

      setDetections((current) =>
        applyManualInventoryCorrection(
          current,
          detection.containerIndex,
          product,
        ),
      );
      setManualCorrectionDetection(null);
    },
    [manualCorrectionDetection],
  );

  const selectAmbiguousProduct = useCallback(
    (detection: ResolvedInventoryDetection, product: ClassifiedProduct) => {
      setDetections((current) =>
        applyManualInventoryCorrection(
          current,
          detection.containerIndex,
          product,
        ),
      );
    },
    [],
  );

  const toggleAmbiguousContainer = useCallback((containerIndex: number) => {
    setExpandedAmbiguousContainers((current) =>
      current.includes(containerIndex)
        ? current.filter((index) => index !== containerIndex)
        : [...current, containerIndex],
    );
  }, []);

  const renderDetection = useCallback(
    ({ item }: { item: ResolvedInventoryDetection }) => {
      const isAdded = addedContainers.includes(item.containerIndex);
      if (!item.product) {
        if (
          item.reason === "ambiguous_name" &&
          item.ambiguousProducts?.length
        ) {
          return (
            <View style={[styles.card, styles.ambiguousCard]}>
              <View style={styles.cardHeading}>
                <IconSymbol
                  name="exclamationmark.triangle.fill"
                  size={22}
                  color="#B45309"
                />
                <Text style={styles.cardTitle}>
                  Bidon {item.containerIndex} — choix nécessaire
                </Text>
              </View>
              <Text style={styles.productName}>{item.detectedName}</Text>
              <Text style={styles.cardHint}>
                Ce nom commercial exact correspond à plusieurs fiches
                réglementaires. Sélectionnez l’AMM qui figure sur votre produit.
              </Text>
              {item.ambiguousProducts.length >= 2 ? (
                <Pressable
                  onPress={() => toggleAmbiguousContainer(item.containerIndex)}
                  style={({ pressed }) => [
                    styles.ambiguousDropdown,
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <View style={styles.ambiguousDropdownCopy}>
                    <Text style={styles.ambiguousDropdownTitle}>
                      Choisir parmi {item.ambiguousProducts.length} fiches
                      réglementaires
                    </Text>
                    <Text style={styles.ambiguousDropdownHint}>
                      {expandedAmbiguousContainers.includes(item.containerIndex)
                        ? "Masquer les choix"
                        : "Afficher les AMM disponibles"}
                    </Text>
                  </View>
                  <IconSymbol
                    name={
                      expandedAmbiguousContainers.includes(item.containerIndex)
                        ? "chevron.up"
                        : "chevron.down"
                    }
                    size={23}
                    color="#0A7EA5"
                  />
                </Pressable>
              ) : null}
              {expandedAmbiguousContainers.includes(item.containerIndex) &&
                item.ambiguousProducts.map((product) => {
                  const status = getInventoryRegulatoryStatus(product);
                  return (
                    <Pressable
                      key={product.amm}
                      onPress={() => selectAmbiguousProduct(item, product)}
                      style={({ pressed }) => [
                        styles.ambiguousOption,
                        pressed && { opacity: 0.75 },
                      ]}
                    >
                      <View style={styles.ambiguousOptionHeader}>
                        <Text style={styles.ambiguousOptionTitle}>
                          AMM {product.amm}
                        </Text>
                        <Text
                          style={[
                            styles.ambiguousOptionStatus,
                            { color: status.color },
                          ]}
                        >
                          {status.label}
                        </Text>
                      </View>
                      <Text style={styles.ambiguousOptionName}>
                        {product.nom}
                        {product.nomsSecondaires
                          ? ` · ${product.nomsSecondaires}`
                          : ""}
                      </Text>
                      <Text style={styles.ambiguousOptionAction}>
                        Choisir cette fiche
                      </Text>
                    </Pressable>
                  );
                })}
            </View>
          );
        }
        return (
          <View style={[styles.card, styles.unresolvedCard]}>
            <View style={styles.cardHeading}>
              <IconSymbol
                name="exclamationmark.triangle.fill"
                size={22}
                color="#B45309"
              />
              <Text style={styles.cardTitle}>
                Bidon {item.containerIndex} non identifié
              </Text>
            </View>
            <Text style={styles.unresolvedText}>
              {item.detectedName ||
                item.detectedAmm ||
                "Étiquette insuffisamment lisible"}
            </Text>
            <Text style={styles.cardHint}>
              {item.reason === "identity_conflict"
                ? "Le nom commercial et le n° AMM lus ne correspondent pas au même bidon. Aucun produit n’est proposé automatiquement."
                : "Aucun produit n’est proposé automatiquement. Prenez une photo plus rapprochée ou utilisez la recherche manuelle."}
            </Text>
            <Pressable
              onPress={() => setManualCorrectionDetection(item)}
              style={({ pressed }) => [
                styles.manualCorrectionButton,
                pressed && { opacity: 0.75 },
              ]}
            >
              <IconSymbol name="pencil" size={18} color="#92400E" />
              <Text style={styles.manualCorrectionButtonText}>
                Corriger manuellement
              </Text>
            </Pressable>
          </View>
        );
      }

      const displayedName = item.stockDisplayName || item.product.nom;
      const regulatoryStatus = getInventoryRegulatoryStatus(item.product);
      const beeWarningLevel: BeeWarningLevel | undefined =
        getBeeWarningForAmm(item.product.amm) ??
        getBeeWarningForConditions(
          (usages[item.product.amm] ?? []).map((usage) => usage.condition),
        );
      const existingStockItem = stock.find(
        (stockItem) => stockItem.amm === item.product?.amm,
      );
      return (
        <View style={styles.card}>
          <View style={styles.cardHeading}>
            <IconSymbol
              name="checkmark.circle.fill"
              size={22}
              color="#15803D"
            />
            <Text style={styles.cardTitle}>Bidon {item.containerIndex}</Text>
          </View>
          <Text style={styles.productName}>{displayedName}</Text>
          <Text style={styles.productMeta}>AMM {item.product.amm}</Text>
          <View
            style={[
              styles.regulatoryBadge,
              {
                backgroundColor: regulatoryStatus.backgroundColor,
                borderColor: regulatoryStatus.color,
              },
            ]}
          >
            <Text
              style={[
                styles.regulatoryBadgeText,
                { color: regulatoryStatus.color },
              ]}
            >
              {regulatoryStatus.label}
            </Text>
          </View>
          {beeWarningLevel ? (
            <View
              style={[
                styles.beeBadge,
                beeWarningLevel === "restricted-during-flowering" &&
                  styles.beeBadgeFlowering,
                beeWarningLevel === "restricted-in-presence-of-bees" &&
                  styles.beeBadgePresence,
              ]}
              accessible
              accessibilityLabel={`Avertissement abeilles : ${getBeeWarningLabel(
                beeWarningLevel,
              )}`}
            >
              <Text style={styles.beeBadgeText}>🐝</Text>
              <Text style={styles.beeBadgeLabel}>
                {getBeeWarningLabel(beeWarningLevel)}
              </Text>
            </View>
          ) : null}
          {item.detectedName && item.detectedName !== displayedName ? (
            <Text style={styles.cardHint}>
              Étiquette lue : {item.detectedName}
            </Text>
          ) : null}
          {item.namePreferredOverAmm ? (
            <View style={styles.namePriorityNotice}>
              <IconSymbol name="info.circle.fill" size={17} color="#0A7EA5" />
              <Text style={styles.namePriorityNoticeText}>
                Nom commercial confirmé ; n° AMM OCR écarté car incohérent.
              </Text>
            </View>
          ) : null}
          {item.manuallyCorrected ? (
            <View style={styles.manualCorrectionNotice}>
              <IconSymbol
                name="checkmark.circle.fill"
                size={17}
                color="#15803D"
              />
              <Text style={styles.manualCorrectionNoticeText}>
                Produit sélectionné manuellement — non décompté.
              </Text>
            </View>
          ) : null}
          <Text style={styles.cardHint}>
            Une seule fiche réglementaire a été retenue automatiquement pour ce
            bidon.
          </Text>
          {existingStockItem ? (
            <View style={styles.duplicateNotice}>
              <IconSymbol
                name="exclamationmark.triangle.fill"
                size={18}
                color="#B45309"
              />
              <Text style={styles.duplicateNoticeText}>
                Déjà en stock :{" "}
                {formatStockQuantity(existingStockItem.quantite)}{" "}
                {existingStockItem.unite}. Saisissez la quantité totale
                réellement présente.
              </Text>
            </View>
          ) : null}
          <Pressable
            disabled={isAdded}
            onPress={() => setSelectedDetection(item)}
            style={({ pressed }) => [
              styles.addButton,
              isAdded && styles.addButtonDone,
              pressed &&
                !isAdded && { opacity: 0.85, transform: [{ scale: 0.98 }] },
            ]}
          >
            <IconSymbol
              name={isAdded ? "checkmark.circle.fill" : "plus.circle.fill"}
              size={20}
              color="#FFFFFF"
            />
            <Text style={styles.addButtonText}>
              {isAdded ? "Quantité enregistrée" : "Saisir la quantité totale"}
            </Text>
          </Pressable>
        </View>
      );
    },
    [
      addedContainers,
      expandedAmbiguousContainers,
      selectAmbiguousProduct,
      stock,
      toggleAmbiguousContainer,
      usages,
    ],
  );

  const hasResults = detections.length > 0;

  return (
    <View style={styles.container}>
      <SafeAreaView edges={["top", "left", "right"]} style={styles.safeArea}>
        <View style={styles.headerBar}>
          <Pressable
            style={({ pressed }) => [
              styles.backButton,
              pressed && { opacity: 0.6 },
            ]}
            onPress={() => router.back()}
            hitSlop={10}
          >
            <IconSymbol name="arrow.left" size={24} color="#FFFFFF" />
          </Pressable>
          <Text style={styles.headerTitle}>Ajout multiple</Text>
          <View style={styles.headerSpacer} />
        </View>

        {isProcessing ? (
          <View style={styles.processingContainer}>
            <ActivityIndicator size="large" color="#0A7EA5" />
            <Text style={styles.processingTitle}>
              Analyse du local en cours…
            </Text>
            <Text style={styles.processingText}>{statusText}</Text>
            <Text style={styles.processingHint}>
              L’application identifie au plus un produit par bidon visible.
            </Text>
          </View>
        ) : hasResults ? (
          <FlatList
            data={detections}
            keyExtractor={(item) => String(item.containerIndex)}
            renderItem={renderDetection}
            initialNumToRender={4}
            maxToRenderPerBatch={4}
            windowSize={5}
            removeClippedSubviews
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.resultsContent}
            ListHeaderComponent={
              <View style={styles.resultsHeader}>
                <Text style={styles.resultsTitle}>Produits détectés</Text>
                <Text style={styles.resultsSubtitle}>
                  {resolvedCount} fiche{resolvedCount > 1 ? "s" : ""}{" "}
                  réglementaire{resolvedCount > 1 ? "s" : ""} retenue
                  {resolvedCount > 1 ? "s" : ""} pour {detections.length} bidon
                  {detections.length > 1 ? "s" : ""}.
                </Text>
                {!isPremium ? (
                  <Text style={styles.resultsCharge}>
                    {automaticSearchCount} recherche
                    {automaticSearchCount > 1 ? "s" : ""} décomptée
                    {automaticSearchCount > 1 ? "s" : ""} pour les bidons
                    identifiés automatiquement.
                  </Text>
                ) : null}
              </View>
            }
            ListFooterComponent={
              <View style={styles.footerAction}>
                <Pressable
                  onPress={() => setDetections([])}
                  style={({ pressed }) => [
                    styles.newPhotoButton,
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  <IconSymbol name="camera.fill" size={20} color="#0A7EA5" />
                  <Text style={styles.newPhotoText}>
                    Analyser une autre zone
                  </Text>
                </Pressable>
              </View>
            }
          />
        ) : (
          <View style={styles.emptyContent}>
            <IconSymbol name="camera.fill" size={76} color="#0A7EA5" />
            <Text style={styles.emptyTitle}>
              Photographiez une zone du local
            </Text>
            <Text style={styles.emptyText}>
              Cadrez une étagère ou quelques bidons, avec les étiquettes
              visibles. Chaque bidon lisible sera rapproché d’une seule fiche
              réglementaire.
            </Text>
            <Pressable
              onPress={takePicture}
              style={({ pressed }) => [
                styles.primaryButton,
                pressed && { opacity: 0.85, transform: [{ scale: 0.98 }] },
              ]}
            >
              <IconSymbol name="camera.fill" size={24} color="#FFFFFF" />
              <Text style={styles.primaryButtonText}>Prendre une photo</Text>
            </Pressable>
            <Pressable
              onPress={pickFromGallery}
              style={({ pressed }) => [
                styles.galleryButton,
                pressed && { opacity: 0.7 },
              ]}
            >
              <IconSymbol name="doc.text.fill" size={22} color="#0A7EA5" />
              <Text style={styles.galleryButtonText}>
                Choisir depuis la galerie
              </Text>
            </Pressable>
            {!isPremium ? (
              <Text style={styles.notice}>
                Avant de photographier : chaque bidon identifié automatiquement
                décompte une recherche. Les bidons non identifiés ou corrigés
                manuellement ne sont pas décomptés.
              </Text>
            ) : null}
          </View>
        )}
      </SafeAreaView>

      <QuantityModal
        visible={Boolean(selectedDetection?.product)}
        productName={
          selectedDetection?.stockDisplayName ||
          selectedDetection?.product?.nom ||
          ""
        }
        mode={
          stock.some((item) => item.amm === selectedDetection?.product?.amm)
            ? "edit"
            : "add"
        }
        initialQuantity={
          stock.find((item) => item.amm === selectedDetection?.product?.amm)
            ?.quantite
        }
        unit={
          stock.find((item) => item.amm === selectedDetection?.product?.amm)
            ?.unite ??
          (selectedDetection?.product
            ? getProductQuantityUnit(selectedDetection.product)
            : "L")
        }
        onCancel={() => setSelectedDetection(null)}
        onConfirm={addSelectedProduct}
      />
      <InventoryManualCorrectionModal
        visible={Boolean(manualCorrectionDetection)}
        detection={manualCorrectionDetection}
        products={products}
        riskPhrases={riskPhrases}
        isPremium={isPremium}
        onCancel={() => setManualCorrectionDetection(null)}
        onSelect={applyManualCorrection}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0A7EA5" },
  safeArea: { flex: 1 },
  headerBar: {
    height: 60,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
  },
  backButton: {
    width: 52,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: { color: "#FFFFFF", fontSize: 18, fontWeight: "700" },
  headerSpacer: { width: 52 },
  emptyContent: {
    flex: 1,
    backgroundColor: "#F5F5F5",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    gap: 16,
  },
  emptyTitle: {
    color: "#1A1A1A",
    fontSize: 23,
    lineHeight: 29,
    fontWeight: "700",
    textAlign: "center",
  },
  emptyText: {
    color: "#55616A",
    fontSize: 16,
    lineHeight: 23,
    textAlign: "center",
  },
  primaryButton: {
    marginTop: 8,
    backgroundColor: "#0A7EA5",
    borderRadius: 14,
    paddingHorizontal: 24,
    paddingVertical: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  primaryButtonText: { color: "#FFFFFF", fontSize: 17, fontWeight: "700" },
  galleryButton: {
    paddingVertical: 10,
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
  },
  galleryButtonText: {
    color: "#0A7EA5",
    fontSize: 15,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  notice: {
    color: "#687076",
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    marginTop: 8,
  },
  processingContainer: {
    flex: 1,
    backgroundColor: "#F5F5F5",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 36,
    gap: 14,
  },
  processingTitle: {
    color: "#1A1A1A",
    fontSize: 21,
    fontWeight: "700",
    textAlign: "center",
    marginTop: 8,
  },
  processingText: { color: "#55616A", fontSize: 16, textAlign: "center" },
  processingHint: {
    color: "#687076",
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
    marginTop: 6,
  },
  resultsContent: { backgroundColor: "#F5F5F5", padding: 18, gap: 12 },
  resultsHeader: { gap: 6, marginBottom: 2 },
  resultsTitle: { color: "#1A1A1A", fontSize: 23, fontWeight: "700" },
  resultsSubtitle: { color: "#55616A", fontSize: 15, lineHeight: 21 },
  resultsCharge: {
    color: "#0A7EA5",
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    padding: 16,
    gap: 8,
    borderWidth: 1,
    borderColor: "#E5E7EB",
  },
  unresolvedCard: { backgroundColor: "#FFFBEB", borderColor: "#FDE68A" },
  ambiguousCard: { backgroundColor: "#FFF7ED", borderColor: "#FDBA74" },
  ambiguousDropdown: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#7DD3FC",
    borderRadius: 10,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  ambiguousDropdownCopy: { flex: 1, gap: 2 },
  ambiguousDropdownTitle: { color: "#0A7EA5", fontSize: 15, fontWeight: "700" },
  ambiguousDropdownHint: { color: "#64748B", fontSize: 12, lineHeight: 17 },
  cardHeading: { flexDirection: "row", alignItems: "center", gap: 8 },
  cardTitle: { color: "#374151", fontSize: 14, fontWeight: "700" },
  productName: {
    color: "#1A1A1A",
    fontSize: 19,
    fontWeight: "700",
    marginTop: 2,
  },
  productMeta: { color: "#0A7EA5", fontSize: 14, fontWeight: "600" },
  regulatoryBadge: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    minWidth: 0,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  regulatoryBadgeText: {
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "700",
  },
  beeBadge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 8,
    borderWidth: 1,
    borderColor: "#F59E0B",
    backgroundColor: "#FEF3C7",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  beeBadgeFlowering: {
    borderColor: "#DC2626",
    backgroundColor: "#FEE2E2",
  },
  beeBadgePresence: {
    borderColor: "#EA580C",
    backgroundColor: "#FFEDD5",
  },
  beeBadgeText: { fontSize: 17, lineHeight: 20 },
  beeBadgeLabel: {
    color: "#92400E",
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "700",
  },
  cardHint: { color: "#687076", fontSize: 13, lineHeight: 18 },
  ambiguousOption: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 10,
    padding: 12,
    gap: 5,
  },
  ambiguousOptionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
    alignItems: "center",
  },
  ambiguousOptionTitle: { color: "#0A7EA5", fontSize: 15, fontWeight: "700" },
  ambiguousOptionStatus: {
    fontSize: 12,
    fontWeight: "700",
    flexShrink: 1,
    textAlign: "right",
  },
  ambiguousOptionName: { color: "#374151", fontSize: 13, lineHeight: 18 },
  ambiguousOptionAction: {
    color: "#0A7EA5",
    fontSize: 13,
    fontWeight: "700",
    marginTop: 2,
  },
  namePriorityNotice: {
    alignSelf: "stretch",
    backgroundColor: "#E0F2FE",
    borderColor: "#7DD3FC",
    borderWidth: 1,
    borderRadius: 9,
    padding: 9,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  namePriorityNoticeText: {
    color: "#075985",
    fontSize: 12,
    lineHeight: 17,
    flex: 1,
    fontWeight: "600",
  },
  manualCorrectionNotice: {
    alignSelf: "stretch",
    backgroundColor: "#F0FDF4",
    borderColor: "#86EFAC",
    borderWidth: 1,
    borderRadius: 9,
    padding: 9,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  manualCorrectionNoticeText: {
    color: "#166534",
    fontSize: 12,
    lineHeight: 17,
    flex: 1,
    fontWeight: "600",
  },
  duplicateNotice: {
    backgroundColor: "#FFFBEB",
    borderColor: "#FDE68A",
    borderWidth: 1,
    borderRadius: 9,
    padding: 10,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  duplicateNoticeText: {
    color: "#92400E",
    fontSize: 13,
    lineHeight: 18,
    flex: 1,
    fontWeight: "600",
  },
  unresolvedText: { color: "#92400E", fontSize: 17, fontWeight: "700" },
  manualCorrectionButton: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderColor: "#D97706",
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 9,
    marginTop: 2,
  },
  manualCorrectionButtonText: {
    color: "#92400E",
    fontSize: 13,
    fontWeight: "700",
  },
  addButton: {
    marginTop: 4,
    backgroundColor: "#15803D",
    borderRadius: 10,
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  addButtonDone: { backgroundColor: "#64748B" },
  addButtonText: { color: "#FFFFFF", fontSize: 15, fontWeight: "700" },
  footerAction: { paddingVertical: 6, alignItems: "center" },
  newPhotoButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
  },
  newPhotoText: { color: "#0A7EA5", fontSize: 15, fontWeight: "700" },
});
