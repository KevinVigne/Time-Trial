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

/** Demi-dimensions de l'enveloppe de la voiture (sert au rendu provisoire avant chargement du modèle). */
export const CHASSIS_HALF = {
  x: MODEL_BODY.halfX * MODEL_SCALE,
  y: ((MODEL_BODY.maxY - MODEL_BODY.minY) / 2) * MODEL_SCALE,
  z: ((MODEL_BODY.maxZ - MODEL_BODY.minZ) / 2) * MODEL_SCALE,
};

/** Masse de la voiture, en kg (fixée explicitement plutôt que par la densité). */
export const CHASSIS_MASS = 1000;

/**
 * Inertie de la voiture (kg·m²), autour des axes x, y, z du corps. Ce sont les valeurs
 * qu'avait l'ancienne boîte unique de 1000 kg : la hitbox change, pas la tenue de route.
 */
export const CHASSIS_INERTIA = { x: 1987, y: 2267, z: 414 };

/** Hauteur du centre de gravité au-dessus du sol (m) : basse, comme sur une F1. */
const CENTER_OF_MASS_HEIGHT = 0.32;

/** Pavé de collision, en mètres, centré sur (x, y, z) relatif à l'origine du corps. */
export interface HitBox {
  name: string;
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
}

/**
 * Hitbox de la carrosserie : plusieurs pavés qui suivent la forme de la F1, relevés pièce
 * par pièce dans le fichier (repère du modèle, avant = +z). Une F1 est étroite au milieu :
 * l'ancienne boîte unique couvrait toute la largeur des roues sur toute la longueur.
 */
const MODEL_HITBOXES = [
  // Pontons et capot moteur, entre les roues
  // Le bas de la coque est remonté (0,30 au lieu de 0,14 dans le fichier) : la coque ne
  // touche la route qu'en fin de course de suspension (réception d'un saut), pas quand les
  // virages relevés chargent la suspension.
  { name: "pontons", minX: -0.51, maxX: 0.51, minY: 0.3, maxY: 0.6, minZ: -0.96, maxZ: 0.25 },
  // Boîte à air au-dessus du capot, derrière le pilote
  { name: "prise d'air", minX: -0.16, maxX: 0.16, minY: 0.6, maxY: 0.757, minZ: -0.75, maxZ: 0.3 },
  // Monocoque et cockpit
  { name: "monocoque", minX: -0.25, maxX: 0.25, minY: 0.3, maxY: 0.62, minZ: 0.25, maxZ: 1.27 },
  // Nez, fin et bas
  { name: "nez", minX: -0.13, maxX: 0.13, minY: 0.18, maxY: 0.42, minZ: 1.27, maxZ: 2.13 },
  // Aileron avant : large et mince
  { name: "aileron avant", minX: -0.744, maxX: 0.744, minY: 0.114, maxY: 0.3, minZ: 1.72, maxZ: 2.164 },
  // Aileron arrière, au-dessus du diffuseur
  { name: "aileron arrière", minX: -0.465, maxX: 0.465, minY: 0.3, maxY: 0.782, minZ: -1.342, maxZ: -0.96 },
] as const;

/** Les roues ont aussi une hitbox (cylindres), qui ne touche que les murs et obstacles, pas le sol. */
const MODEL_TIRE_HALF_WIDTH = [0.134, 0.134, 0.162, 0.162];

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

export const HITBOXES: readonly HitBox[] = MODEL_HITBOXES.map((b) => ({
  name: b.name,
  x: ((b.minX + b.maxX) / 2 - ORIGIN.x) * MODEL_SCALE,
  y: ((b.minY + b.maxY) / 2 - ORIGIN.y) * MODEL_SCALE,
  z: ((b.minZ + b.maxZ) / 2 - ORIGIN.z) * MODEL_SCALE,
  hx: ((b.maxX - b.minX) / 2) * MODEL_SCALE,
  hy: ((b.maxY - b.minY) / 2) * MODEL_SCALE,
  hz: ((b.maxZ - b.minZ) / 2) * MODEL_SCALE,
}));

/** Demi-largeur de chaque pneu (m), dans l'ordre des roues. */
export const TIRE_HALF_WIDTH: readonly number[] = MODEL_TIRE_HALF_WIDTH.map((w) => w * MODEL_SCALE);

/** Hauteur de l'origine du corps quand les roues touchent le sol, suspension détendue. */
export const CHASSIS_REST_HEIGHT = Math.max(...WHEELS.map((w) => w.radius - w.yCenter));

/**
 * Centre de gravité, relatif à l'origine du corps. Bas : un choc sur une roue (à hauteur
 * d'essieu) ne fait pas basculer la voiture comme si son poids était en haut de la coque.
 */
export const CENTER_OF_MASS = { x: 0, y: CENTER_OF_MASS_HEIGHT - CHASSIS_REST_HEIGHT, z: 0 };
