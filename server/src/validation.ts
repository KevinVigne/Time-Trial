/**
 * Validation d'un tour : le serveur ne croit pas le temps annoncé, il **rejoue** les
 * commandes dans le même moteur (code partagé avec le client) et recalcule le temps.
 *
 * Un tour est refusé s'il ne se reproduit pas exactement : commandes modifiées, temps
 * falsifié, règles de simulation différentes, raccourci… Le temps classé est toujours
 * celui recalculé par le serveur.
 *
 * Limite connue : ça n'empêche pas un tour « assisté » (commandes calculées par un
 * programme), qui reste un vrai tour dans le moteur. C'est la même limite que les
 * jeux de course qui valident par rejeu.
 */
import { isReplay, type Replay } from "@time-trial/shared/replay";
import { simulateRun } from "@time-trial/shared/simulate";
import type { Track } from "@time-trial/shared/track";
import { getTrackInfo } from "@time-trial/shared/tracks";
import { physicsVersion } from "@time-trial/shared/version";

/** 5 minutes à 60 pas par seconde : borne le temps de calcul d'une validation. */
export const MAX_STEPS = 60 * 60 * 5;
/** Écart toléré entre le temps annoncé et le temps recalculé. Le rejeu est exact : 0 en pratique. */
export const TIME_TOLERANCE_MS = 1;

export type ValidationError = { ok: false; status: number; code: string; error: string };
export type Validation =
  | { ok: true; replay: Replay; track: Track; physics: string; timeMs: number }
  | ValidationError;

const fail = (status: number, code: string, error: string): ValidationError => ({ ok: false, status, code, error });

const tracks = new Map<string, Track>();
export function trackFor(slug: string): Track | null {
  const info = getTrackInfo(slug);
  if (!info) return null;
  let track = tracks.get(slug);
  if (!track) {
    track = info.create();
    tracks.set(slug, track);
  }
  return track;
}

export async function validateReplay(value: unknown): Promise<Validation> {
  if (!isReplay(value)) return fail(400, "invalid_replay", "Enregistrement illisible.");
  const replay = value;
  if (replay.steps > MAX_STEPS) return fail(400, "too_long", "Tour trop long (5 minutes au plus).");

  const track = trackFor(replay.track);
  if (!track) return fail(404, "unknown_track", `Circuit inconnu : ${replay.track}.`);

  const physics = physicsVersion(track);
  if (replay.physics !== physics) {
    return fail(
      409,
      "physics_mismatch",
      "Ton jeu n'utilise pas les mêmes règles que le serveur : recharge la page pour récupérer la dernière version.",
    );
  }

  const result = await simulateRun(track, replay);
  if (!result.finished || result.stepsUsed !== replay.steps || result.timeMs === null) {
    return fail(422, "not_reproducible", "Le serveur n'a pas pu reproduire ce tour : il n'est pas validé.");
  }
  if (Math.abs(result.timeMs - replay.timeMs) > TIME_TOLERANCE_MS) {
    return fail(422, "time_mismatch", "Le temps annoncé ne correspond pas au tour rejoué : il n'est pas validé.");
  }
  return { ok: true, replay, track, physics, timeMs: result.timeMs };
}
