/**
 * Circuits connus, par identifiant (slug). Le serveur n'accepte que ceux-ci : il doit
 * pouvoir reconstruire exactement le circuit pour rejouer un tour.
 */
import { createLacetsTrack, createTestTrack, type Track } from "./track";

export interface TrackInfo {
  slug: string;
  name: string;
  /** Une phrase pour le menu d'accueil. */
  description: string;
  create(): Track;
}

export const TRACKS: Record<string, TrackInfo> = {
  "first-steps": {
    slug: "first-steps",
    name: "First Steps",
    description: "Plat et rapide : longues lignes droites, chicane, épingle à drifter et raccourcis à trouver.",
    create: createTestTrack,
  },
  "col-des-lacets": {
    slug: "col-des-lacets",
    name: "Col des Lacets",
    description: "Épingles relevées en montée, tremplin, spirale qui passe sous elle-même.",
    create: createLacetsTrack,
  },
};

export const DEFAULT_TRACK = "first-steps";

export function getTrackInfo(slug: string): TrackInfo | undefined {
  return Object.hasOwn(TRACKS, slug) ? TRACKS[slug] : undefined;
}
