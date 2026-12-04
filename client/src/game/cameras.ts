/**
 * Caméras au choix (touche C ou Options → Jeu), mémorisées dans le navigateur.
 * Les caméras de poursuite suivent la voiture par derrière ; la vue capot est fixée
 * sur la voiture, juste devant le pilote.
 */
export interface CameraMode {
  id: "chase" | "near" | "far" | "hood";
  label: string;
  /** Poursuite : distance derrière la voiture et hauteur (m). */
  distance: number;
  height: number;
  /** Champ de vision de base (degrés). */
  fov: number;
}

export const CAMERA_MODES: readonly CameraMode[] = [
  { id: "chase", label: "Poursuite", distance: 8, height: 3.2, fov: 70 },
  { id: "near", label: "Proche", distance: 5.6, height: 2.1, fov: 72 },
  { id: "far", label: "Lointaine", distance: 11.5, height: 4.6, fov: 66 },
  { id: "hood", label: "Capot", distance: 0, height: 0, fov: 78 },
];

const KEY = "time-trial:camera";

export function loadCameraMode(): CameraMode {
  try {
    const id = localStorage.getItem(KEY);
    return CAMERA_MODES.find((m) => m.id === id) ?? CAMERA_MODES[0];
  } catch {
    return CAMERA_MODES[0];
  }
}

export function saveCameraMode(mode: CameraMode) {
  try {
    localStorage.setItem(KEY, mode.id);
  } catch {
    /* ignoré */
  }
}
