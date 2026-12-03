/**
 * Paramètres de conduite réglables en direct (panneau T dans le jeu).
 * Ce module n'importe rien du DOM : la physique peut l'utiliser en test sans navigateur.
 */

export interface TuningParam {
  key: string;
  label: string;
  group: string;
  min: number;
  max: number;
  step: number;
  value: number; // valeur par défaut
}

const PARAMS = [
  // Moteur et freins
  { key: "engineForce", label: "Force moteur", group: "Moteur", min: 500, max: 6000, step: 50, value: 2600 },
  { key: "reverseForce", label: "Force marche arrière", group: "Moteur", min: 200, max: 3000, step: 50, value: 1300 },
  { key: "brakeForce", label: "Force de freinage", group: "Moteur", min: 5, max: 200, step: 1, value: 60 },
  { key: "boostAccel", label: "Accélération boost (m/s²)", group: "Moteur", min: 0, max: 40, step: 1, value: 14 },
  { key: "boostMaxSpeed", label: "Vitesse max boost (m/s)", group: "Moteur", min: 30, max: 120, step: 1, value: 70 },
  { key: "boostDuration", label: "Durée du boost (s)", group: "Moteur", min: 0.2, max: 4, step: 0.1, value: 1.2 },

  // Direction
  { key: "maxSteer", label: "Braquage max (rad)", group: "Direction", min: 0.2, max: 0.9, step: 0.01, value: 0.5 },
  { key: "steerSpeed", label: "Vitesse de braquage", group: "Direction", min: 1, max: 12, step: 0.1, value: 3.5 },
  { key: "steerReturn", label: "Retour au centre", group: "Direction", min: 1, max: 20, step: 0.1, value: 6 },
  { key: "highSpeedSteer", label: "Braquage restant à haute vitesse", group: "Direction", min: 0.1, max: 1, step: 0.01, value: 0.4 },
  { key: "highSpeed", label: "Vitesse « haute » (m/s)", group: "Direction", min: 10, max: 80, step: 1, value: 40 },

  // Adhérence et suspension
  { key: "frictionSlip", label: "Adhérence des roues", group: "Châssis", min: 0.5, max: 10, step: 0.1, value: 3 },
  { key: "sideFriction", label: "Adhérence latérale", group: "Châssis", min: 0.1, max: 3, step: 0.05, value: 1 },
  { key: "suspStiffness", label: "Raideur suspension", group: "Châssis", min: 5, max: 100, step: 1, value: 30 },
  { key: "suspCompression", label: "Amortissement (compression)", group: "Châssis", min: 0.5, max: 10, step: 0.1, value: 2.4 },
  { key: "suspRelaxation", label: "Amortissement (détente)", group: "Châssis", min: 0.5, max: 10, step: 0.1, value: 2.8 },
  { key: "suspTravel", label: "Débattement max (m)", group: "Châssis", min: 0.05, max: 0.6, step: 0.01, value: 0.3 },
  { key: "linearDamping", label: "Frottement de l'air", group: "Châssis", min: 0, max: 0.5, step: 0.01, value: 0.05 },
  { key: "angularDamping", label: "Amortissement de rotation", group: "Châssis", min: 0, max: 5, step: 0.05, value: 0.8 },

  // Drift
  { key: "driftMinSpeedKmh", label: "Vitesse min pour drifter (km/h)", group: "Drift", min: 20, max: 150, step: 1, value: 60 },
  { key: "driftExitSpeedKmh", label: "Vitesse de sortie (km/h)", group: "Drift", min: 5, max: 100, step: 1, value: 30 },
  { key: "driftSteerMin", label: "Braquage requis (fraction)", group: "Drift", min: 0.1, max: 1, step: 0.05, value: 0.6 },
  { key: "driftRearGrip", label: "Adhérence arrière en drift", group: "Drift", min: 0.05, max: 1, step: 0.05, value: 0.3 },
  { key: "driftYawTorque", label: "Couple de rotation", group: "Drift", min: 0, max: 20000, step: 100, value: 6000 },
  { key: "driftMaxSlipDeg", label: "Angle max de couple (°)", group: "Drift", min: 10, max: 80, step: 1, value: 45 },
  { key: "driftSpinSlipDeg", label: "Angle de tête-à-queue (°)", group: "Drift", min: 40, max: 120, step: 1, value: 80 },
  { key: "driftAlign", label: "Réalignement de la trajectoire (rad/s)", group: "Drift", min: 0, max: 4, step: 0.05, value: 0.9 },
  { key: "driftBrakeFactor", label: "Frein pendant le drift", group: "Drift", min: 0, max: 1, step: 0.05, value: 0.15 },
  { key: "driftReleaseTime", label: "Délai de sortie (s)", group: "Drift", min: 0.05, max: 1, step: 0.05, value: 0.25 },
] as const satisfies readonly TuningParam[];

export type TuningKey = (typeof PARAMS)[number]["key"];
export type Tuning = Record<TuningKey, number>;

export const TUNING_PARAMS: readonly TuningParam[] = PARAMS;

export function defaultTuning(): Tuning {
  return Object.fromEntries(PARAMS.map((p) => [p.key, p.value])) as Tuning;
}

/** Instance partagée : la physique la lit à chaque pas, le panneau la modifie. */
export const tuning: Tuning = defaultTuning();

export function resetTuning() {
  Object.assign(tuning, defaultTuning());
}

/** Applique des valeurs partielles (ex. depuis localStorage), en ignorant l'inconnu et les valeurs invalides. */
export function applyTuning(values: Partial<Record<string, unknown>>) {
  for (const p of PARAMS) {
    const v = values[p.key];
    if (typeof v === "number" && Number.isFinite(v)) {
      tuning[p.key] = Math.min(p.max, Math.max(p.min, v));
    }
  }
}

/** Seules les valeurs modifiées par rapport aux défauts. */
export function changedTuning(): Partial<Tuning> {
  const out: Partial<Tuning> = {};
  for (const p of PARAMS) if (tuning[p.key] !== p.value) out[p.key] = tuning[p.key];
  return out;
}
