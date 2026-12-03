/**
 * Géométrie du modèle de voiture (« Low Poly F1 » de SainDeveloper, Fab).
 *
 * Les mesures ci-dessous ont été relevées dans `public/models/lowpolyf1.glb` :
 * repère du modèle en mètres-modèle, +z vers l'avant, +y vers le haut, y = 0 au sol.
 * La physique et le rendu en dérivent tous les deux, pour que les roues affichées
 * tombent exactement sur les roues simulées.
 *
 * Aucun import ici (ni Three.js ni Rapier) : le module sert aussi aux tests sans navigateur.
 */

export const MODEL_URL = "models/lowpolyf1.glb";

/** Mise à l'échelle du modèle : 3,506 × 1,37 ≈ 4,80 m de long, 2,04 m de large. */
export const MODEL_SCALE = 1.37;

/** Noms des pièces de chaque roue dans le fichier, dans l'ordre des roues de la physique. */
export const WHEEL_PART_NAMES = [
  ["Tire_FL", "Rim_FL", "InsideCover_FL"],
  ["Tire_FR", "Rim_FR", "InsideCover_FR"],
  ["Tire_RL", "Rim_RL", "InsideCover_RL"],
  ["Tire_RR", "Rim_RR", "InsideCover_RR"],
] as const;

// --- Mesures brutes du fichier (unités du modèle) ---

/** Centre et rayon de chaque roue, dans le même ordre que WHEEL_PART_NAMES. */
const MODEL_WHEELS = [
  { x: 0.605, y: 0.263, z: 1.333, radius: 0.277 }, // 0 avant gauche
  { x: -0.605, y: 0.263, z: 1.333, radius: 0.277 }, // 1 avant droite
  { x: 0.583, y: 0.29, z: -0.887, radius: 0.291 }, // 2 arrière gauche
  { x: -0.583, y: 0.29, z: -0.887, radius: 0.291 }, // 3 arrière droite
];

/**
 * Boîte de collision : largeur et longueur totales (ailerons compris), mais en hauteur
 * seulement la coque — sinon la boîte descendrait au niveau des roues et frotterait le sol.
 */
const MODEL_BODY = { halfX: 0.745, minY: 0.14, maxY: 0.8, minZ: -1.342, maxZ: 2.164 };

/** Origine du corps rigide dans le repère du modèle : le centre de la boîte de collision. */
const ORIGIN = {
  x: 0,
  y: (MODEL_BODY.minY + MODEL_BODY.maxY) / 2,
  z: (MODEL_BODY.minZ + MODEL_BODY.maxZ) / 2,
};

export interface WheelGeometry {
  x: number;
  /** Hauteur du centre de la roue au repos (suspension détendue), relative à l'origine. */
  yCenter: number;
  z: number;
  radius: number;
  /** Roue directrice (avant) ou motrice (arrière). */
  front: boolean;
}

/** Demi-dimensions de la boîte de collision, en mètres. */
export const CHASSIS_HALF = {
  x: MODEL_BODY.halfX * MODEL_SCALE,
  y: ((MODEL_BODY.maxY - MODEL_BODY.minY) / 2) * MODEL_SCALE,
  z: ((MODEL_BODY.maxZ - MODEL_BODY.minZ) / 2) * MODEL_SCALE,
};

/** Masse de la voiture, en kg (fixée explicitement plutôt que par la densité). */
export const CHASSIS_MASS = 1000;

/** Position du modèle 3D dans le groupe de la voiture, pour aligner son origine sur celle du corps. */
export const MODEL_OFFSET = {
  x: -ORIGIN.x * MODEL_SCALE,
  y: -ORIGIN.y * MODEL_SCALE,
  z: -ORIGIN.z * MODEL_SCALE,
};

export const WHEELS: readonly WheelGeometry[] = MODEL_WHEELS.map((w, i) => ({
  x: w.x * MODEL_SCALE,
  yCenter: (w.y - ORIGIN.y) * MODEL_SCALE,
  z: (w.z - ORIGIN.z) * MODEL_SCALE,
  radius: w.radius * MODEL_SCALE,
  front: i < 2,
}));

/** Hauteur de l'origine du corps quand les roues touchent le sol, suspension détendue. */
export const CHASSIS_REST_HEIGHT = Math.max(...WHEELS.map((w) => w.radius - w.yCenter));
