import { createHash, randomBytes } from "node:crypto";

/**
 * Identification par pseudo : à l'inscription, le serveur donne un jeton aléatoire que le
 * navigateur garde et renvoie à chaque requête (`Authorization: Bearer <jeton>`).
 * La base ne stocke que son empreinte SHA-256 : une fuite de la base ne livre pas les jetons.
 */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Extrait le jeton d'un en-tête `Authorization: Bearer …`. */
export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,100})$/.exec(header ?? "");
  return match ? match[1] : null;
}

/** 3 à 16 caractères : lettres, chiffres, tiret et tiret bas. */
export const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,16}$/;
