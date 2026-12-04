/**
 * Paramètres de conduite réglables en direct (panneau T dans le jeu).
 * Ce module n'importe rien du DOM : la physique peut l'utiliser en test sans navigateur.
 *
 * Les valeurs par défaut imitent la voiture Stadium de Trackmania 2020. Nadeo n'a jamais
 * publié sa physique : on reproduit ce que la communauté a mesuré (rapports de boîte à
 * 102 / 162 / 235 / 342 km/h, pas de glisse sur route en dessous d'environ 600 km/h,
 * drift au frein au-dessus d'environ 180-190 km/h, drift qui ne coûte pas de vitesse).
 * La gravité et les courbes d'accélération et de braquage sont des estimations.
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
  { key: "power", label: "Puissance moteur (×)", group: "Moteur", min: 0.3, max: 3, step: 0.05, value: 1 },
  { key: "shiftTime", label: "Pause au passage de rapport (s)", group: "Moteur", min: 0, max: 0.5, step: 0.01, value: 0.1 },
  { key: "brakeDecel", label: "Freinage (m/s²)", group: "Moteur", min: 5, max: 60, step: 1, value: 22 },
  { key: "coastDecel", label: "Frein moteur au lâcher (m/s²)", group: "Moteur", min: 0, max: 10, step: 0.1, value: 1.2 },
  { key: "reverseAccel", label: "Accélération en marche arrière (m/s²)", group: "Moteur", min: 1, max: 30, step: 0.5, value: 9 },
  { key: "reverseMaxKmh", label: "Vitesse max en marche arrière (km/h)", group: "Moteur", min: 10, max: 200, step: 5, value: 90 },
  { key: "boostAccel", label: "Accélération boost (m/s²)", group: "Moteur", min: 0, max: 60, step: 1, value: 18 },
  { key: "boostDuration", label: "Durée du boost (s)", group: "Moteur", min: 0.2, max: 4, step: 0.1, value: 1 },

  // Direction et adhérence
  { key: "turnRadius", label: "Rayon de virage (×)", group: "Direction", min: 0.4, max: 2.5, step: 0.05, value: 1 },
  { key: "yawResponse", label: "Réactivité du lacet (1/s)", group: "Direction", min: 2, max: 60, step: 1, value: 20 },
  { key: "gripAccel", label: "Adhérence latérale max (m/s²)", group: "Direction", min: 20, max: 300, step: 5, value: 120 },

  // Châssis
  { key: "gravity", label: "Gravité (m/s²)", group: "Châssis", min: 5, max: 40, step: 0.5, value: 15 },
  { key: "suspStiffness", label: "Raideur suspension", group: "Châssis", min: 5, max: 150, step: 1, value: 80 },
  { key: "suspCompression", label: "Amortissement (compression)", group: "Châssis", min: 0.5, max: 10, step: 0.1, value: 3 },
  { key: "suspRelaxation", label: "Amortissement (détente)", group: "Châssis", min: 0.5, max: 10, step: 0.1, value: 3.5 },
  { key: "suspTravel", label: "Débattement max (m)", group: "Châssis", min: 0.05, max: 0.6, step: 0.01, value: 0.3 },
  { key: "borderScrape", label: "Perte de vitesse contre une bordure (m/s²)", group: "Châssis", min: 0, max: 40, step: 0.5, value: 2 },
  { key: "landingKeep", label: "Vitesse gardée à la réception d'un saut (perte max, ×|v|)", group: "Châssis", min: 0, max: 1, step: 0.05, value: 0.3 },
  { key: "borderJumpKmh", label: "Vitesse mini pour franchir une bordure (km/h)", group: "Châssis", min: 0, max: 500, step: 5, value: 180 },
  { key: "borderJumpAngle", label: "Angle mini pour franchir une bordure (°)", group: "Châssis", min: 0, max: 90, step: 1, value: 30 },
  { key: "borderJumpLift", label: "Saut pour franchir une bordure (m/s vers le haut)", group: "Châssis", min: 0, max: 20, step: 0.5, value: 7 },
  { key: "borderJumpAngleMax", label: "Angle maxi pour franchir (au-delà : mur) (°)", group: "Châssis", min: 0, max: 90, step: 1, value: 60 },
  { key: "grassGrip", label: "Adhérence dans l'herbe (× route)", group: "Châssis", min: 0.02, max: 1, step: 0.01, value: 0.12 },
  { key: "grassPower", label: "Accélération dans l'herbe (× route)", group: "Châssis", min: 0.1, max: 1, step: 0.05, value: 0.6 },
  { key: "grassDrag", label: "Frottement de l'herbe, 4 roues (m/s²)", group: "Châssis", min: 0, max: 30, step: 0.5, value: 3 },
  { key: "kerbDecel", label: "Freinage des vibreurs, 4 roues dessus (m/s²)", group: "Châssis", min: 0, max: 40, step: 0.5, value: 8 },
  { key: "borderKeep", label: "Frôlement de bordure rendu (perte max, ×|v|)", group: "Châssis", min: 0, max: 0.5, step: 0.01, value: 0.12 },
  { key: "borderAlign", label: "Alignement le long d'une bordure (1/s)", group: "Châssis", min: 0, max: 30, step: 0.5, value: 10 },
  { key: "roadAlign", label: "Alignement sur la route (1/s)", group: "Châssis", min: 0, max: 30, step: 0.5, value: 8 },
  { key: "downforce", label: "Appui aérodynamique (×v²)", group: "Châssis", min: 0, max: 0.02, step: 0.0005, value: 0.002 },
  { key: "downforceMax", label: "Appui max (m/s²)", group: "Châssis", min: 0, max: 40, step: 1, value: 6 },
  { key: "airLevel", label: "Remise à plat en l'air (1/s²)", group: "Châssis", min: 0, max: 20, step: 0.5, value: 4 },
  { key: "airRollDamp", label: "Anti-roulis et anti-tangage en l'air (1/s)", group: "Châssis", min: 0, max: 30, step: 0.5, value: 5 },
  { key: "slopeAssist", label: "Aide en montée (0 = gravité réelle, 1 = la pente ne ralentit pas)", group: "Moteur", min: 0, max: 1, step: 0.05, value: 0.8 },
  { key: "surfaceFollow", label: "Vitesse gardée aux changements de pente (part max, ×|v|)", group: "Châssis", min: 0, max: 1, step: 0.05, value: 0.05 },
  { key: "airAngularDamping", label: "Amortissement de rotation en l'air", group: "Châssis", min: 0, max: 5, step: 0.05, value: 1 },

  // Drift
  { key: "driftMinKmh", label: "Vitesse min pour drifter (km/h)", group: "Drift", min: 50, max: 400, step: 5, value: 185 },
  { key: "driftExitKmh", label: "Vitesse de sortie (km/h)", group: "Drift", min: 20, max: 300, step: 5, value: 110 },
  { key: "driftSteerMin", label: "Braquage requis (fraction)", group: "Drift", min: 0.1, max: 1, step: 0.05, value: 0.5 },
  { key: "driftAngleRate", label: "Rotation en drift au braquage (°/s)", group: "Drift", min: 10, max: 300, step: 5, value: 70 },
  { key: "driftAlign", label: "Retour naturel de l'angle (1/s)", group: "Drift", min: 0, max: 5, step: 0.1, value: 0 },
  { key: "driftTurn", label: "Virage plus serré en drift (×)", group: "Drift", min: 0.8, max: 2.5, step: 0.05, value: 1.3 },
  { key: "driftDrag", label: "Freinage en travers à 90° (m/s²)", group: "Drift", min: 0, max: 40, step: 0.5, value: 12 },
  { key: "driftBrakeFactor", label: "Frein pendant le drift", group: "Drift", min: 0, max: 1, step: 0.05, value: 0.3 },
  { key: "driftReleaseTime", label: "Délai de sortie sans braquage (s)", group: "Drift", min: 0, max: 1, step: 0.05, value: 0.2 },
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
