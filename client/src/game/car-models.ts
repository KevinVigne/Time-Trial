import { MODEL_OFFSET, MODEL_SCALE, MODEL_URL, WHEEL_PART_NAMES } from "@time-trial/shared/car-model";
import { GAME } from "./art";
import type { SKIN_ZONES } from "./skin";

/**
 * Modèles 3D de voiture au choix du joueur. Le choix est purement visuel : la physique,
 * la hitbox et le classement sont les mêmes pour tous. Chaque modèle est donc recalé pour
 * que ses roues tombent sur les roues simulées.
 */

export type Zone = (typeof SKIN_ZONES)[number]["key"];

export interface PartStyle {
  color: number;
  /** paint : peinture ; trim : pièce technique plus mate ; keep : matériau du fichier. */
  finish: "paint" | "trim" | "keep";
  glow?: number;
  /** Zone du skin choisi par le joueur : la couleur vient alors du skin. */
  zone?: Zone;
}

export interface CarModel {
  id: string;
  label: string;
  /** Chemin sous public/. */
  url: string;
  /** Échelle et décalage du fichier dans le repère du corps physique. */
  scale: number;
  offset: { x: number; y: number; z: number };
  /** Noms des pièces de chaque roue, dans l'ordre des roues de la physique. */
  wheelParts: readonly (readonly string[])[];
  /** Style par préfixe de nom de pièce ; le premier qui correspond gagne, "" = par défaut. */
  livery: readonly [prefix: string, style: PartStyle][];
  credit: string;
}

export const CAR_MODELS: readonly CarModel[] = [
  {
    id: "lowpoly-f1",
    label: "F1 low poly",
    url: MODEL_URL,
    scale: MODEL_SCALE,
    offset: MODEL_OFFSET,
    wheelParts: WHEEL_PART_NAMES,
    livery: [
      ["Body Halo", { color: GAME.graphite, finish: "trim" }],
      ["Body", { color: GAME.pilotBlue, finish: "paint", zone: "body" }],
      ["Rear Wing", { color: GAME.signalYellow, finish: "paint", zone: "wing" }],
      ["Rim_", { color: GAME.signalYellow, finish: "paint", zone: "rims" }],
      ["Front Wing Base", { color: GAME.bodyWhite, finish: "paint", zone: "nose" }],
      ["Number", { color: GAME.bodyWhite, finish: "paint", zone: "nose" }],
      ["Onboard Camera", { color: GAME.bodyWhite, finish: "paint", zone: "nose" }],
      ["Cockpit", { color: GAME.ink, finish: "trim" }],
      ["Exhaust", { color: GAME.metal, finish: "trim" }],
      ["Rear Light", { color: GAME.kerbRed, finish: "trim", glow: 1 }],
      ["Tire_", { color: 0, finish: "keep" }], // flancs texturés d'origine
      ["Bottom", { color: 0, finish: "keep" }], // fond plat, invisible en jeu
      ["", { color: GAME.graphite, finish: "trim" }], // suspensions, rétros, volant…
    ],
    credit: "« Low Poly F1 », SainDeveloper (Fab)",
  },
  {
    // Converti depuis un STL par scripts/import-f1-2022.mts, déjà dans le repère du corps.
    id: "f1-2022",
    label: "F1 2022",
    url: "models/f1-2022.glb",
    scale: 1,
    offset: { x: 0, y: 0, z: 0 },
    wheelParts: [
      ["Tire_FL", "Rim_FL"],
      ["Tire_FR", "Rim_FR"],
      ["Tire_RL", "Rim_RL"],
      ["Tire_RR", "Rim_RR"],
    ],
    livery: [
      ["Body", { color: GAME.pilotBlue, finish: "paint", zone: "body" }],
      ["Nose", { color: GAME.bodyWhite, finish: "paint", zone: "nose" }],
      ["Rear Wing", { color: GAME.signalYellow, finish: "paint", zone: "wing" }],
      ["Rim_", { color: GAME.signalYellow, finish: "paint", zone: "rims" }],
      ["Tire_", { color: GAME.ink, finish: "trim" }],
      ["Floor", { color: GAME.ink, finish: "trim" }],
      ["", { color: GAME.graphite, finish: "trim" }], // suspensions, halo, volant…
    ],
    credit: "« F1 2022 » (STL fourni par le joueur)",
  },
];

export const DEFAULT_MODEL = CAR_MODELS[0];
const STORAGE_KEY = "time-trial:car-model";

export function loadCarModel(): CarModel {
  try {
    const id = localStorage.getItem(STORAGE_KEY);
    return CAR_MODELS.find((m) => m.id === id) ?? DEFAULT_MODEL;
  } catch {
    return DEFAULT_MODEL;
  }
}

export function saveCarModel(model: CarModel) {
  try {
    localStorage.setItem(STORAGE_KEY, model.id);
  } catch {
    /* ignoré */
  }
}
