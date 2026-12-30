import { z } from "zod";
import { COOKIE_NAME } from "../shared/const.js";
import { getSessionCookieOptions } from "./_core/cookies";
import { invokeLLM } from "./_core/llm";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { storagePut } from "./storage";
import { syncDevice, incrementDeviceSearch } from "./db";
import { parseInventoryOcrResponse } from "./inventory-ocr";
import { premiumProofSchema } from "../shared/premium";
import { checkPhotoAccess } from "./photo-access";
import { decidePremium } from "./premium-verification";
import { sharedStockRouter } from "./shared-stock-router";

const FREE_SEARCH_LIMIT = 50;

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query((opts) => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return {
        success: true,
      } as const;
    }),
  }),

  // Root analyzeLabel endpoint (for compatibility with label-scanner)
  analyzeLabel: publicProcedure
    .input(
      z.object({
        imageUrl: z.string().url(),
        proof: premiumProofSchema.optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const refusal = await checkPhotoAccess(ctx.req, input.proof);
      if (refusal) {
        return {
          success: false,
          data: { productName: "", amm: "", function: "" },
          error: refusal,
          raw: "",
        };
      }
      try {
        console.log("[analyzeLabel] Starting OCR analysis, imageUrl length:", input.imageUrl.length);

        // If the imageUrl is a Data URL (base64), upload it to S3 first to get a public URL.
        // The LLM proxy does not support large base64 Data URLs — it returns empty content.
        let imageUrl = input.imageUrl;
        if (imageUrl.startsWith("data:")) {
          console.log("[analyzeLabel] Detected Data URL, uploading to S3...");
          const matches = imageUrl.match(/^data:([^;]+);base64,(.+)$/);
          if (matches) {
            const mimeType = matches[1];
            const base64Data = matches[2];
            const buffer = Buffer.from(base64Data, "base64");
            const ext = mimeType.split("/")[1] || "jpg";
            const key = `ocr-temp/${Date.now()}.${ext}`;
            const uploaded = await storagePut(key, buffer, mimeType);
            imageUrl = uploaded.url;
            console.log("[analyzeLabel] Uploaded to S3, URL:", imageUrl.substring(0, 80) + "...");
          }
        }

        // Call LLM with the public URL
        const response = await invokeLLM({
          messages: [
            {
              role: "system",
              content: `Tu es un expert en analyse d'étiquettes de produits phytosanitaires français.

Ta mission : extraire EXACTEMENT les informations telles qu'elles apparaissent sur l'étiquette.

INFORMATIONS À EXTRAIRE :

1. **Nom commercial** (OBLIGATOIRE) :
   - C'est le nom de marque du produit, généralement en GROS caractères en haut de l'étiquette
   - Copie-le EXACTEMENT comme il est écrit (majuscules, minuscules, espaces, tirets, apostrophes)
   - Exemples : "ROUNDUP ULTRA", "Glyphos 360", "CALYPSO SC 480", "CINCH PRO"
   - ATTENTION : Ne confonds PAS les lettres similaires :
     * C et N sont différents
     * I et l (L minuscule) sont différents
     * O et 0 (zéro) sont différents
   - Vérifie lettre par lettre avant de répondre

2. **Numéro AMM** (OBLIGATOIRE) :
   - Format : EXACTEMENT 7 chiffres (exemple : 2150918, 8800006, 9800336)
   - Cherche "AMM" ou "N° AMM" ou "Autorisation de Mise sur le Marché" sur l'étiquette
   - Le numéro AMM est généralement près du bas de l'étiquette ou dans une section "Informations réglementaires"
   - Vérifie chaque chiffre individuellement (0 vs O, 1 vs I, 2 vs Z, 5 vs S, 8 vs B)
   - Si tu ne trouves pas de numéro à 7 chiffres, mets ""
   - IMPORTANT : Ne confonds PAS le numéro AMM avec d'autres numéros (lot, code-barres, etc.)

RÉPONSE ATTENDUE (JSON) :
{
  "productName": "NOM EXACT DU PRODUIT",
  "amm": "7 chiffres ou chaîne vide",
  "function": "Type de produit (herbicide, fongicide, insecticide, etc.) si visible"
}

ATTENTION :
- Ne modifie JAMAIS le nom commercial (pas de correction, pas de traduction)
- Si l'étiquette est floue ou illisible, mets "" pour les champs concernés
- Sois précis et exact
- Vérifie chaque lettre et chaque chiffre individuellement
- Pour les lettres : évite les confusions (C vs N, I vs l, O vs 0)
- Pour les chiffres de l'AMM : vérifie deux fois (0 vs O, 1 vs I, 2 vs Z, 5 vs S, 8 vs B, 9 vs g)
- Le numéro AMM doit être cohérent avec le nom du produit`,
            },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Analyse cette étiquette de produit phytosanitaire et extrait le nom commercial, le numéro AMM et la fonction.",
                },
                {
                  type: "image_url",
                  image_url: {
                    url: imageUrl,
                  },
                },
              ],
            },
          ],
          response_format: { type: "json_object" },
          // IMPORTANT: disable thinking mode for vision tasks — thinking with budget_tokens:128
          // causes the model to return only 3 chars (empty JSON) when processing large images.
          // @ts-ignore — extra payload field passed through to the API
          thinking: { budget_tokens: 0 },
          maxTokens: 1024,
        });

        console.log("[analyzeLabel] LLM response received:", {
          choices_length: response.choices?.length,
          content_type: typeof response.choices?.[0]?.message?.content,
          content_length: (response.choices?.[0]?.message?.content as string)?.length || 0,
          finish_reason: response.choices?.[0]?.finish_reason,
        });

        const messageContent = response.choices?.[0]?.message?.content;
        let content = typeof messageContent === "string" ? messageContent : "";

        if (!content) {
          console.error("[analyzeLabel] LLM returned empty content. Full response:", JSON.stringify(response).substring(0, 500));
          return {
            success: false,
            data: { productName: "", amm: "", function: "" },
            error: "LLM returned empty response",
            raw: "",
          };
        }

        // Clean content: remove markdown code blocks and trim
        content = content.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim();

        // CRITICAL: Clean JSON content BEFORE parsing to avoid parse errors
        // Remove problematic characters that break JSON.parse
        content = content
          .replace(/<[^>]*>/g, "") // Remove HTML/XML tags like <active>
          .replace(/[™®©]/g, "") // Remove trademark symbols
          .replace(/[\u2018\u2019]/g, "'") // Replace smart quotes with regular quotes
          .replace(/[\u201C\u201D]/g, '"') // Replace smart double quotes
          .replace(/[\u2013\u2014]/g, "-"); // Replace em/en dashes

        // Parse the JSON response
        try {
          const parsed = JSON.parse(content);
          // Clean productName: remove special characters except letters, numbers, spaces, and hyphens
          const cleanProductName = (parsed.productName || parsed.nom || "")
            .replace(/[^\w\s\-]/g, " ") // Remove special chars except word chars, spaces, hyphens
            .replace(/\s+/g, " ") // Normalize multiple spaces
            .trim();
          return {
            success: true,
            data: {
              productName: cleanProductName,
              amm: parsed.amm || "",
              function: parsed.function || "",
            },
            raw: content,
          };
        } catch (parseError: any) {
          console.error("[analyzeLabel] JSON parse error:", parseError.message);
          console.error("[analyzeLabel] Failed content (500 chars):", content.substring(0, 500));
          // Try to extract JSON from the response
          const jsonMatch = content.match(/\{[^}]+\}/);
          if (jsonMatch) {
            try {
              const parsed = JSON.parse(jsonMatch[0]);
              const cleanProductName = (parsed.productName || parsed.nom || "")
                .replace(/[^\w\s\-]/g, " ")
                .replace(/\s+/g, " ")
                .trim();
              return {
                success: true,
                data: {
                  productName: cleanProductName,
                  amm: parsed.amm || "",
                  function: parsed.function || "",
                },
                raw: content,
              };
            } catch {
              // Ignore nested parse error
            }
          }
          return {
            success: false,
            data: { productName: "", amm: "", function: "" },
            error: `Failed to parse response: ${parseError.message}`,
            raw: content,
          };
        }
      } catch (error: any) {
        console.error("[analyzeLabel] Error analyzing label:", error?.message || error);
        console.error("[analyzeLabel] Stack:", error?.stack || "No stack");
        return {
          success: false,
          data: { productName: "", amm: "", function: "" },
          error: error?.message || "Unknown error",
          raw: error?.message || "Unknown error",
        };
      }
    }),

  /**
   * Analyse une photographie d'étagère ou de local. Chaque élément retourné
   * représente un seul bidon visible : l'API ne renvoie jamais de variantes
   * possibles pour un même contenant.
   */
  analyzeInventoryPhoto: publicProcedure
    .input(
      z.object({
        imageUrl: z.string().url(),
        proof: premiumProofSchema.optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const refusal = await checkPhotoAccess(ctx.req, input.proof);
      if (refusal) {
        return { success: false, data: { containers: [] }, error: refusal };
      }
      try {
        console.log(
          "[analyzeInventoryPhoto] Starting multi-container analysis, imageUrl length:",
          input.imageUrl.length,
        );

        let imageUrl = input.imageUrl;
        if (imageUrl.startsWith("data:")) {
          const matches = imageUrl.match(/^data:([^;]+);base64,(.+)$/);
          if (!matches) {
            return { success: false, data: { containers: [] }, error: "Invalid image data" };
          }

          const mimeType = matches[1];
          const buffer = Buffer.from(matches[2], "base64");
          const ext = mimeType.split("/")[1] || "jpg";
          const uploaded = await storagePut(
            `inventory-temp/${Date.now()}.${ext}`,
            buffer,
            mimeType,
          );
          imageUrl = uploaded.url;
        }

        const response = await invokeLLM({
          messages: [
            {
              role: "system",
              content: [
                "Tu analyses une photographie d'une zone de stockage de produits phytosanitaires français.",
                "OBJECTIF : identifier les bidons et emballages dont l'étiquette est lisible.",
                "RÈGLES IMPÉRATIVES :",
                "- Chaque élément de la réponse correspond à UN seul bidon ou emballage physique visible.",
                "- Ne retourne JAMAIS plusieurs propositions, variantes ou alternatives pour un même bidon.",
                "- Ne duplique jamais un même bidon, même si son étiquette comporte plusieurs zones de texte.",
                "- Retourne uniquement le nom commercial affiché en grand SUR CE MÊME bidon et le numéro AMM à 7 chiffres imprimé sur CE MÊME bidon, s'il est lisible.",
                "- Ne rapproche jamais un nom lu sur un bidon avec le numéro AMM, un code ou le nom d'un autre bidon voisin.",
                "- Si le nom commercial est lisible mais que l'AMM n'est pas parfaitement lisible SUR LE MÊME bidon, retourne le nom et laisse amm vide. Il vaut mieux une AMM vide qu'une AMM prise sur le bidon voisin.",
                "- Si l'AMM est lisible mais que le nom ne l'est pas, retourne l'AMM et laisse productName vide.",
                "- Ne complète jamais une AMM par déduction à partir du nom : transcris-la uniquement si ses 7 chiffres sont lisibles sur le même contenant.",
                "- Si le nom ou l'AMM est incertain, laisse le champ concerné vide. N'invente jamais une valeur et ne déduis jamais un produit à partir de ta connaissance générale.",
                "- Ignore les produits trop flous, cachés ou sans étiquette lisible.",
                "- Le nom commercial doit être court et correspondre au nom affiché en grand sur l'étiquette.",
                "RÉPONSE ATTENDUE : JSON strict, sans texte supplémentaire.",
                '{ "containers": [{ "productName": "NOM COMMERCIAL", "amm": "1234567" }] }',
              ].join("\n"),
            },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Identifie chaque bidon phytosanitaire lisible sur cette photo. Ne mélange jamais les informations de deux bidons : retourne au plus une identité strictement lue sur chaque bidon.",
                },
                {
                  type: "image_url",
                  image_url: { url: imageUrl },
                },
              ],
            },
          ],
          response_format: { type: "json_object" },
          // @ts-ignore L'option est transmise au proxy de modèle de vision.
          thinking: { budget_tokens: 0 },
          maxTokens: 2048,
        });

        const content = response.choices?.[0]?.message?.content;
        const containers = typeof content === "string" ? parseInventoryOcrResponse(content) : [];
        if (containers.length === 0) {
          return {
            success: false,
            data: { containers: [] },
            error: "No readable containers detected",
          };
        }

        return { success: true, data: { containers } };
      } catch (error: any) {
        console.error(
          "[analyzeInventoryPhoto] Error analyzing inventory:",
          error?.message || error,
        );
        return {
          success: false,
          data: { containers: [] },
          error: error?.message || "Unknown error",
        };
      }
    }),


  sharedStock: sharedStockRouter,

  // ─── Device tracking endpoints ─────────────────────────────────────────────
  device: router({
    /**
     * Synchronise l'appareil au démarrage de l'app.
     * Crée l'entrée si absente, met à jour isPremium.
     * Retourne { searchCount, isPremium }.
     */
    sync: publicProcedure
      .input(
        z.object({
          deviceId: z.string().min(1).max(255),
          isPremium: z.boolean(),
          // allowDowngrade: si false, ne rétrograde pas isPremium true→false en base.
          // Mettre false au démarrage de l'app, true quand IAPProvider confirme l'expiration.
          allowDowngrade: z.boolean().default(true),
          proof: premiumProofSchema.optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { isPremium, revoked } = await decidePremium(input.isPremium, input.proof);
        const device = await syncDevice(input.deviceId, isPremium, input.allowDowngrade);
        if (!device) {
          return { searchCount: 0, isPremium, revoked, offline: true };
        }
        return {
          searchCount: device.searchCount,
          isPremium: device.isPremium,
          /** L'app doit retirer Premium : le store a démenti l'abonnement. */
          revoked,
          offline: false,
        };
      }),

    /**
     * Incrémente le compteur de recherche côté serveur.
     * Retourne { allowed, searchCount }.
     * Si allowed = false, l'app doit bloquer la recherche et proposer Premium.
     */
    incrementSearch: publicProcedure
      .input(
        z.object({
          deviceId: z.string().min(1).max(255),
          isPremium: z.boolean(),
          amount: z.number().int().min(1).max(FREE_SEARCH_LIMIT).default(1),
        })
      )
      .mutation(async ({ input }) => {
        // input.isPremium n'est qu'une déclaration : seul le statut enregistré
        // en base, issu de device.sync, lève la limite.
        const result = await incrementDeviceSearch(input.deviceId, FREE_SEARCH_LIMIT, input.amount);
        return result;
      }),
  }),
});

export type AppRouter = typeof appRouter;
