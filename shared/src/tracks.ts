/**
 * Circuits connus, par identifiant (slug). Le serveur n'accepte que ceux-ci : il doit
 * pouvoir reconstruire exactement le circuit pour rejouer un tour.
 */
import { createTestTrack, type Track } from "./track";

export interface TrackInfo {
  slug: string;
  name: string;
  create(): Track;
}

export const TRACKS: Record<string, TrackInfo> = {
  "first-steps": { slug: "first-steps", name: "First Steps", create: createTestTrack },
};

export const DEFAULT_TRACK = "first-steps";

export function getTrackInfo(slug: string): TrackInfo | undefined {
  return Object.hasOwn(TRACKS, slug) ? TRACKS[slug] : undefined;
}
