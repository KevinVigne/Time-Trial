/**
 * Meilleur tour local, gardé dans le navigateur : temps, splits et rejeu (pour le fantôme).
 */
import { isReplay, type Replay } from "@time-trial/shared/replay";

export interface BestRun {
  timeMs: number;
  splits: number[];
  replay: Replay;
}

const key = (track: string) => `time-trial:best:${track}`;

/**
 * Relit le record d'un circuit. Un record fait avec d'autres règles de simulation
 * (`physics` différent) est ignoré : son temps n'est plus comparable et son fantôme
 * ne suivrait plus la même trajectoire.
 */
export function loadBest(track: string, physics: string): BestRun | null {
  try {
    const raw = localStorage.getItem(key(track));
    if (raw === null) return null;
    const run = JSON.parse(raw) as Partial<BestRun> | null;
    if (!run || !isReplay(run.replay) || run.replay.physics !== physics) return null;
    if (typeof run.timeMs !== "number" || !Number.isFinite(run.timeMs) || run.timeMs <= 0) return null;
    return {
      timeMs: run.timeMs,
      splits: Array.isArray(run.splits) ? run.splits.filter((v) => Number.isFinite(v)) : [],
      replay: run.replay,
    };
  } catch {
    return null;
  }
}

export function saveBest(track: string, run: BestRun) {
  try {
    localStorage.setItem(key(track), JSON.stringify(run));
  } catch {
    /* stockage plein ou indisponible : le record reste en mémoire pour la session */
  }
}

/** Dernier tour terminé (temps et splits), pour l'écart « bleu » aux checkpoints. */
export interface LastRun {
  timeMs: number;
  splits: number[];
  physics: string;
}

const lastKey = (track: string) => `time-trial:last:${track}`;

export function loadLast(track: string, physics: string): LastRun | null {
  try {
    const run = JSON.parse(localStorage.getItem(lastKey(track)) ?? "null") as Partial<LastRun> | null;
    if (!run || run.physics !== physics || typeof run.timeMs !== "number" || !Array.isArray(run.splits)) return null;
    return { timeMs: run.timeMs, splits: run.splits.filter((v) => Number.isFinite(v)), physics };
  } catch {
    return null;
  }
}

export function saveLast(track: string, run: LastRun) {
  try {
    localStorage.setItem(lastKey(track), JSON.stringify(run));
  } catch {
    /* ignoré : le dernier tour reste en mémoire pour la session */
  }
}
