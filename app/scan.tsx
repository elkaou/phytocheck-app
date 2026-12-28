import { useState, useRef, useCallback } from "react";
import {
  Text,
  View,
  Pressable,
  StyleSheet,
  Alert,
  ActivityIndicator,
  Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { useCameraPermissions } from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import * as FileSystem from "expo-file-system/legacy";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { searchProducts } from "@/lib/product-service";
import { useApp } from "@/lib/app-context";
import { useData } from "@/lib/data-context";
import { trpc } from "@/lib/trpc";
import { getPremiumProof } from "@/lib/premium-proof";
import { PHOTO_PREMIUM_REQUIRED, PHOTO_QUOTA_EXCEEDED } from "@/shared/premium";

export default function ScanScreen() {
  const router = useRouter();
  const { performSearch, isPremium } = useApp();
  const { products: dynamicProducts, riskPhrases: dynamicRiskPhrases } = useData();
  const [permission, requestPermission] = useCameraPermissions();

  const [isProcessing, setIsProcessing] = useState(false);
  const [statusText, setStatusText] = useState("Analyse de l'étiquette en cours...");

  const analyzeMutation = trpc.analyzeLabel.useMutation();

  const processImage = useCallback(
    async (uri: string) => {
      if (!isPremium) {
        Alert.alert(
          "Fonction Premium",
          "La reconnaissance d’un produit par photo est disponible avec l’offre Premium. La recherche manuelle par produit ou numéro AMM reste gratuite.",
          [
            { text: "Plus tard", style: "cancel" },
            { text: "Voir Premium", onPress: () => router.replace("/premium" as any) },
          ],
        );
        return;
      }
      // Check search limit FIRST (before processing image)
      const canDo = await performSearch();
      if (!canDo) {
        Alert.alert(
          "Limite atteinte",
          "Vous avez atteint la limite de recherches gratuites. Passez à Premium pour des recherches illimitées.",
          [
            { text: "Annuler" },
            {
              text: "Voir Premium",
              onPress: () => router.replace("/premium" as any),
            },
          ]
        );
        return;
      }

      setIsProcessing(true);
      setStatusText("Lecture de l'image...");
      try {
        console.log("[Scan] Starting image processing for URI:", uri);
        console.log("[Scan] Platform:", Platform.OS);

        // Compresser l'image avant envoi : redimensionner à 1200px max, qualité 0.7
        // Réduit la taille de ~1.5MB à ~200-300KB pour accélérer l'analyse LLM
        setStatusText("Compression de l'image...");
        console.log("[Scan] Compressing image...");
        const compressed = await manipulateAsync(
          uri,
          [{ resize: { width: 1200 } }],
          { compress: 0.7, format: SaveFormat.JPEG }
        );
        console.log("[Scan] Image compressed, URI:", compressed.uri);

        // Read file directly with FileSystem
        setStatusText("Lecture de l'image...");
        console.log("[Scan] Reading file with FileSystem.readAsStringAsync...");
        const base64 = await FileSystem.readAsStringAsync(compressed.uri, {
          encoding: FileSystem.EncodingType.Base64,
        });
        console.log("[Scan] Base64 obtained successfully, length:", base64.length);

        setStatusText("Envoi au serveur d'analyse...");
        
        // Create Data URL (same format as working label-scanner)
        const imageUrl = `data:image/jpeg;base64,${base64}`;
        console.log("[Scan] Data URL created, length:", imageUrl.length);

        // Call server OCR via tRPC
        setStatusText("Identification du produit...");
        console.log("[Scan] Calling analyzeMutation.mutateAsync...");
        const result = await analyzeMutation.mutateAsync({
          imageUrl: imageUrl,
          proof: getPremiumProof(),
        });
        console.log("[Scan] Server response:", result);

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

        if (result.success && result.data && (result.data.productName || result.data.amm)) {
          let searchQuery = result.data.productName || result.data.amm || "";
          let results = searchProducts(searchQuery, 50, dynamicProducts, dynamicRiskPhrases);
          
          // If no results with full name, try each word individually (for names like "Belkar™ Arylex™ active")
          if (results.length === 0 && result.data.productName) {
            const words = result.data.productName.split(/\s+/).filter((w: string) => w.length >= 3);
            for (const word of words) {
              results = searchProducts(word, 50, dynamicProducts, dynamicRiskPhrases);
              if (results.length > 0) {
                searchQuery = word;
                break;
              }
            }
          }
          
          // If still no results, try by AMM
          if (results.length === 0 && result.data.amm) {
            results = searchProducts(result.data.amm, 50, dynamicProducts, dynamicRiskPhrases);
            searchQuery = result.data.amm;
          }
          
          if (results.length === 0) {
            // No results found
            const detectedInfo = result.data?.productName
              ? `Nom détecté : "${result.data.productName}"`
              : result.data?.amm
                ? `AMM détecté : "${result.data.amm}"`
                : "";
            Alert.alert(
              "Produit non trouvé",
              `Aucun produit trouvé dans la base de données.\n${detectedInfo}\n\nEssayez la recherche manuelle.`,
              [{ text: "OK", onPress: () => setIsProcessing(false) }]
            );
          } else {
            // Redirect to search screen with detected name (same as manual search)
            router.replace({
              pathname: "/(tabs)/search" as any,
              params: { q: searchQuery },
            });
          }
        } else {
          Alert.alert(
            "Texte non reconnu",
            "Impossible d'identifier le produit sur cette image. Essayez de prendre une photo plus nette de l'étiquette, en vous assurant que le nom du produit ou le numéro AMM est bien visible.",
            [{ text: "Réessayer", onPress: () => setIsProcessing(false) }]
          );
        }
      } catch (error: any) {
        console.error("[Scan] Error:", error);
        const errorMessage = error?.message || error?.toString() || "Erreur inconnue";
        console.error("[Scan] Error details:", errorMessage);
        
        // Détection d'erreur réseau
        const isNetworkError =
          errorMessage.toLowerCase().includes("network") ||
          errorMessage.toLowerCase().includes("fetch") ||
          errorMessage.toLowerCase().includes("timeout") ||
          errorMessage.toLowerCase().includes("failed to fetch") ||
          errorMessage.toLowerCase().includes("network request failed");

        let alertTitle: string;
        let userMessage: string;

        if (isNetworkError) {
          alertTitle = "Connexion requise";
          userMessage = "L'analyse de photo nécessite une connexion internet.\n\nVérifiez que votre Wi-Fi ou données mobiles sont activés, puis réessayez.";
        } else if (errorMessage.includes("TRPCClientError")) {
          alertTitle = "Erreur serveur";
          userMessage = "Impossible de contacter le serveur d'analyse. Vérifiez votre connexion internet et réessayez.";
        } else {
          alertTitle = "Erreur d'analyse";
          userMessage = "Une erreur est survenue lors de l'analyse de l'image. Veuillez réessayer.";
        }

        Alert.alert(
          alertTitle,
          userMessage,
          [{ text: "OK", onPress: () => setIsProcessing(false) }]
        );
      } finally {
        setIsProcessing(false);
      }
    },
    [performSearch, router, analyzeMutation, isPremium]
  );

  const takePicture = useCallback(async () => {
    try {
      const result = await ImagePicker.launchCameraAsync({
        quality: 0.8,
        exif: false,
      });
      if (result.canceled) {
        setIsProcessing(false);
        return;
      }
      if (result.assets[0]?.uri) {
        await processImage(result.assets[0].uri);
      }
    } catch (error) {
      setIsProcessing(false);
      Alert.alert("Erreur", "Impossible de prendre la photo.");
    }
  }, [processImage]);

  const pickFromGallery = useCallback(async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.8,
        exif: false,
      });
      if (result.canceled) {
        setIsProcessing(false);
        return;
      }
      if (result.assets[0]?.uri) {
        await processImage(result.assets[0].uri);
      }
    } catch (error) {
      setIsProcessing(false);
    }
  }, [processImage]);

  // Permission handling
  if (!permission) {
    return (
      <View style={styles.container}>
        <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1 }}>
          <View style={styles.headerBar}>
            <Pressable
              style={({ pressed }) => [styles.backButton, pressed && { opacity: 0.6 }]}
              onPress={() => router.back()}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <IconSymbol name="arrow.left" size={24} color="#FFFFFF" />
            </Pressable>
            <Text style={styles.headerBarTitle}>Scanner une étiquette</Text>
            <View style={{ width: 48 }} />
          </View>
          <View style={styles.centerContent}>
            <ActivityIndicator size="large" color="#0a7ea5" />
          </View>
        </SafeAreaView>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.container}>
        <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1 }}>
          <View style={styles.headerBar}>
            <Pressable
              style={({ pressed }) => [styles.backButton, pressed && { opacity: 0.6 }]}
              onPress={() => router.back()}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <IconSymbol name="arrow.left" size={24} color="#FFFFFF" />
            </Pressable>
            <Text style={styles.headerBarTitle}>Scanner une étiquette</Text>
            <View style={{ width: 48 }} />
          </View>
          <View style={styles.centerContent}>
            <IconSymbol name="camera.fill" size={64} color="#687076" />
            <Text style={styles.permissionText}>
              PhytoCheck a besoin d'accéder à votre appareil photo pour scanner
              les étiquettes de produits.
            </Text>
            <Pressable
              style={({ pressed }) => [
                styles.permissionButton,
                pressed && { opacity: 0.85 },
              ]}
              onPress={requestPermission}
            >
              <Text style={styles.permissionButtonText}>
                Continuer
              </Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.galleryButton,
                pressed && { opacity: 0.7 },
              ]}
              onPress={pickFromGallery}
            >
              <Text style={styles.galleryButtonText}>
                Choisir depuis la galerie
              </Text>
            </Pressable>
          </View>
        </SafeAreaView>
      </View>
    );
  }

  if (isProcessing) {
    return (
      <View style={styles.container}>
        <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1 }}>
          <View style={styles.headerBar}>
            <Pressable
              style={({ pressed }) => [styles.backButton, pressed && { opacity: 0.6 }]}
              onPress={() => {
                setIsProcessing(false);
                router.back();
              }}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <IconSymbol name="arrow.left" size={24} color="#FFFFFF" />
            </Pressable>
            <Text style={styles.headerBarTitle}>Analyse en cours</Text>
            <View style={{ width: 48 }} />
          </View>
          <View style={styles.centerContent}>
            <ActivityIndicator size="large" color="#0a7ea5" />
            <Text style={styles.processingText}>{statusText}</Text>
            <Text style={styles.processingSubtext}>
              Identification du nom et du numéro AMM
            </Text>
          </View>
        </SafeAreaView>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1 }}>
        <View style={styles.headerBar}>
          <Pressable
            style={({ pressed }) => [styles.backButton, pressed && { opacity: 0.6 }]}
            onPress={() => router.back()}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <IconSymbol name="arrow.left" size={24} color="#FFFFFF" />
          </Pressable>
          <Text style={styles.headerBarTitle}>Scanner une étiquette</Text>
          <View style={{ width: 48 }} />
        </View>

        <View style={styles.centerContent}>
          <IconSymbol name="camera.fill" size={80} color="#0a7ea5" />
          <Text style={styles.instructionText}>
            Prenez une photo de l'étiquette du produit
          </Text>
          <Text style={styles.instructionSubtext}>
            Vous pourrez recadrer la photo après la prise
          </Text>
          
          <Pressable
            style={({ pressed }) => [
              styles.cameraButton,
              pressed && { opacity: 0.85 },
            ]}
            onPress={takePicture}
          >
            <IconSymbol name="camera.fill" size={24} color="#FFFFFF" />
            <Text style={styles.cameraButtonText}>
              Prendre une photo
            </Text>
          </Pressable>
          
          <Pressable
            style={({ pressed }) => [
              styles.galleryButton,
              pressed && { opacity: 0.7 },
            ]}
            onPress={pickFromGallery}
          >
            <IconSymbol name="doc.text.fill" size={24} color="#0a7ea5" />
            <Text style={styles.galleryButtonText}>
              Choisir depuis la galerie
            </Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0a7ea5",
  },
  headerBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    paddingVertical: 10,
    backgroundColor: "#0a7ea5",
  },
  headerBarTitle: {
    fontSize: 18,
    fontWeight: "600",
    color: "#FFFFFF",
    flex: 1,
    textAlign: "center",
    marginHorizontal: 4,
  },
  backButton: {
    padding: 12,
    minWidth: 56,
    minHeight: 56,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 10,
  },
  centerContent: {
    flex: 1,
    backgroundColor: "#F5F5F5",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 40,
    gap: 16,
  },
  permissionText: {
    fontSize: 16,
    color: "#687076",
    textAlign: "center",
    lineHeight: 24,
  },
  permissionButton: {
    backgroundColor: "#0a7ea5",
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 32,
    marginTop: 8,
  },
  permissionButtonText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  instructionText: {
    fontSize: 18,
    fontWeight: "600",
    color: "#1A1A1A",
    textAlign: "center",
    marginTop: 16,
  },
  instructionSubtext: {
    fontSize: 14,
    color: "#687076",
    textAlign: "center",
  },
  cameraButton: {
    backgroundColor: "#0a7ea5",
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 32,
    marginTop: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cameraButtonText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  galleryButton: {
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  galleryButtonText: {
    fontSize: 14,
    color: "#0a7ea5",
    textDecorationLine: "underline",
  },
  processingText: {
    fontSize: 18,
    fontWeight: "600",
    color: "#1A1A1A",
    marginTop: 16,
    textAlign: "center",
  },
  processingSubtext: {
    fontSize: 14,
    color: "#687076",
  },
  cameraContainer: {
    flex: 1,
    backgroundColor: "#000",
  },
  camera: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  scanFrame: {
    width: 280,
    height: 200,
    position: "relative",
  },
  corner: {
    position: "absolute",
    width: 30,
    height: 30,
    borderColor: "#FFFFFF",
  },
  cornerTL: {
    top: 0,
    left: 0,
    borderTopWidth: 3,
    borderLeftWidth: 3,
  },
  cornerTR: {
    top: 0,
    right: 0,
    borderTopWidth: 3,
    borderRightWidth: 3,
  },
  cornerBL: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 3,
    borderLeftWidth: 3,
  },
  cornerBR: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 3,
    borderRightWidth: 3,
  },
  guideText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "600",
    marginTop: 20,
    textShadowColor: "rgba(0,0,0,0.5)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingVertical: 24,
    paddingHorizontal: 20,
    backgroundColor: "#1A1A1A",
  },
  gallerySmallButton: {
    width: 60,
    alignItems: "center",
    gap: 4,
  },
  gallerySmallText: {
    fontSize: 11,
    color: "#FFFFFF",
  },
  captureButton: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 4,
    borderColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  captureInner: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: "#FFFFFF",
  },
});
