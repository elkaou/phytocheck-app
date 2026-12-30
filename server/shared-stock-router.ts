import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { premiumProofSchema } from "../shared/premium";
import { memberNameSchema, memberTokenSchema, stockNameSchema, syncInputSchema } from "../shared/shared-stock";
import { publicProcedure, router } from "./_core/trpc";
import { clientAddress, type AddressedRequest } from "./photo-access";
import {
  createInvitation,
  createSharedStock,
  joinSharedStock,
  leaveSharedStock,
  recoverSharedStock,
  removeMember,
  renameSharedStock,
  syncSharedStock,
} from "./shared-stock";

const HOUR_MS = 60 * 60 * 1000;
/** Empêche de deviner un code d'invitation par essais successifs. */
export const ATTEMPTS_PER_HOUR = 30;
let windowStart = 0;
const attempts = new Map<string, number>();

function allowAttempt(req: AddressedRequest): boolean {
  if (Date.now() - windowStart > HOUR_MS) {
    windowStart = Date.now();
    attempts.clear();
  }
  const address = clientAddress(req);
  const count = (attempts.get(address) ?? 0) + 1;
  attempts.set(address, count);
  return count <= ATTEMPTS_PER_HOUR;
}

/** Réservé aux tests. */
export function resetAttempts(): void {
  attempts.clear();
}

const tooMany = { ok: false, error: "too_many_attempts" } as const;

/** Une erreur SQL brute citerait la requête et ses valeurs : ne pas l'envoyer au téléphone. */
async function guarded<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    console.error(`[Stock partagé] ${name}:`, cause instanceof Error ? cause.message : "erreur inconnue");
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Service momentanément indisponible" });
  }
}

/** Uniquement des mutations : leurs jetons voyagent dans le corps, jamais dans l'adresse. */
export const sharedStockRouter = router({
  create: publicProcedure
    .input(z.object({ stockName: stockNameSchema, memberName: memberNameSchema, proof: premiumProofSchema }))
    .mutation(({ ctx, input }) =>
      guarded("create", async () =>
        allowAttempt(ctx.req) ? createSharedStock(input.stockName, input.memberName, input.proof) : tooMany,
      ),
    ),
  recover: publicProcedure
    .input(z.object({ proof: premiumProofSchema }))
    .mutation(({ ctx, input }) =>
      guarded("recover", async () => (allowAttempt(ctx.req) ? recoverSharedStock(input.proof) : tooMany)),
    ),
  join: publicProcedure
    .input(z.object({ code: z.string().min(1).max(40), memberName: memberNameSchema }))
    .mutation(({ ctx, input }) =>
      guarded("join", async () => (allowAttempt(ctx.req) ? joinSharedStock(input.code, input.memberName) : tooMany)),
    ),
  invite: publicProcedure
    .input(z.object({ token: memberTokenSchema }))
    .mutation(({ input }) => guarded("invite", () => createInvitation(input.token))),
  rename: publicProcedure
    .input(z.object({ token: memberTokenSchema, name: stockNameSchema }))
    .mutation(({ input }) => guarded("rename", () => renameSharedStock(input.token, input.name))),
  removeMember: publicProcedure
    .input(z.object({ token: memberTokenSchema, memberId: z.string().uuid() }))
    .mutation(({ input }) => guarded("removeMember", () => removeMember(input.token, input.memberId))),
  leave: publicProcedure
    .input(z.object({ token: memberTokenSchema }))
    .mutation(({ input }) => guarded("leave", () => leaveSharedStock(input.token))),
  sync: publicProcedure
    .input(syncInputSchema)
    .mutation(({ input }) => guarded("sync", () => syncSharedStock(input))),
});
