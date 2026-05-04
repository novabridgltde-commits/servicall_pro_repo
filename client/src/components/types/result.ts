/**
 * Result helpers — utilitaires pour normaliser les erreurs.
 * Source unique de vérité pour la fonction `getErrorMessage`
 * utilisée dans les schémas Zod et les couches de validation côté shared/.
 */

export function toError(e: unknown): Error {
  if (e instanceof Error) return e;
  if (typeof e === "string") return new Error(e);
  try {
    return new Error(JSON.stringify(e));
  } catch {
    return new Error("Unknown error");
  }
}

export function getErrorMessage(e: unknown): string {
  return toError(e).message;
}
