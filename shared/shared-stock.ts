import { z } from "zod";
import { premiumProofSchema } from "./premium";

/** Responsable compris. */
export const MAX_SHARED_STOCK_MEMBERS = 5;
export const MAX_SHARED_STOCK_PRODUCTS = 2000;
export const MAX_OPERATIONS_PER_SYNC = 200;

const label = (max: number) => z.string().trim().min(1).max(max);

export const memberTokenSchema = z.string().min(20).max(100);
export const memberNameSchema = label(40);
export const stockNameSchema = label(60);

/**
 * Un mouvement, et non une quantité finale : deux retraits faits hors ligne
 * s'additionnent au lieu de s'écraser. L'identifiant, créé par le téléphone,
 * permet de renvoyer le même mouvement sans le compter deux fois.
 */
export const stockOperationSchema = z.object({
  id: z.string().uuid(),
  amm: label(40),
  delta: z.number().finite().min(-1_000_000).max(1_000_000),
  unite: z.enum(["L", "Kg"]),
  occurredAt: z.number().int().positive(),
  product: z.object({
    nom: label(300),
    secondaryName: z.string().trim().max(300).optional(),
    classification: z.string().max(100),
    titulaire: z.string().max(300),
    fonctions: z.string().max(500),
    etat: z.string().max(100),
  }),
});
export type StockOperation = z.infer<typeof stockOperationSchema>;

export const syncInputSchema = z.object({
  token: memberTokenSchema,
  /** Dernière version reçue ; 0 pour tout recevoir. */
  since: z.number().int().min(0),
  operations: z.array(stockOperationSchema).max(MAX_OPERATIONS_PER_SYNC),
  /** Envoyée par le responsable pour prolonger le partage. */
  proof: premiumProofSchema.optional(),
});
export type SyncInput = z.infer<typeof syncInputSchema>;

export type SharedStockError =
  /** Jeton inconnu : membre retiré ou partage supprimé. Le téléphone garde sa copie. */
  | "not_member"
  | "not_owner"
  | "premium_required"
  /** Le store n'a pas pu répondre : réessayer plus tard. */
  | "premium_unavailable"
  /** Cet abonnement a déjà un stock partagé, récupérable sur ce téléphone. */
  | "already_exists"
  | "not_found"
  | "invalid_code"
  | "full"
  | "paused"
  | "too_many_attempts";

export type OperationResult = { id: string; status: "applied" | "unit_mismatch" | "too_many_products" };

export type SharedStockMember = { id: string; name: string; role: "owner" | "editor" };

export type SharedStockItem = {
  amm: string;
  nom: string;
  secondaryName?: string;
  classification: string;
  titulaire: string;
  fonctions: string;
  etat: string;
  /** 0 : le produit n'est plus en stock. */
  quantite: number;
  unite: "L" | "Kg";
  dateAjout: string;
};

export type SyncResponse = {
  stockName: string;
  /** « paused » : abonnement du responsable terminé. Les mouvements ne sont pas pris. */
  status: "active" | "paused";
  memberId: string;
  members: SharedStockMember[];
  version: number;
  /** Vrai si `items` contient tout le stock et remplace la copie du téléphone. */
  full: boolean;
  items: SharedStockItem[];
  results: OperationResult[];
};
