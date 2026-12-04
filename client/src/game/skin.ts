/**
 * Skin de la voiture du joueur : quatre zones de couleur et une finition, mémorisés dans
 * le navigateur. Purement visuel : rien ne change dans la physique ni le classement.
 * Le fantôme garde son blanc givré, quel que soit le skin.
 */

export type Finish = "satin" | "brillant" | "mat" | "metal";

export interface Skin {
  /** Carrosserie (pontons, capot, coque). */
  body: string;
  /** Aileron arrière : la zone la plus visible depuis la caméra de poursuite. */
  wing: string;
  /** Jantes. */
  rims: string;
  /** Nez, aileron avant, numéro et caméra embarquée. */
  nose: string;
  finish: Finish;
}

export const SKIN_ZONES: { key: Exclude<keyof Skin, "finish">; label: string }[] = [
  { key: "body", label: "Carrosserie" },
  { key: "wing", label: "Aileron arrière" },
  { key: "nose", label: "Nez et aileron avant" },
  { key: "rims", label: "Jantes" },
];

export const FINISHES: { id: Finish; label: string; roughness: number; metalness: number }[] = [
  { id: "satin", label: "Satiné", roughness: 0.35, metalness: 0.1 },
  { id: "brillant", label: "Brillant", roughness: 0.15, metalness: 0.05 },
  { id: "mat", label: "Mat", roughness: 0.8, metalness: 0 },
  { id: "metal", label: "Métallisé", roughness: 0.3, metalness: 0.65 },
];

/** Livrées toutes prêtes (noms et couleurs inventés : aucune écurie réelle). */
export const PRESETS: { name: string; skin: Skin }[] = [
  { name: "Heure dorée", skin: { body: "#2448d8", wing: "#ffc93c", rims: "#ffc93c", nose: "#f7f5f0", finish: "satin" } },
  { name: "Braise", skin: { body: "#c8231e", wing: "#f3eee5", rims: "#1d1a1f", nose: "#f3eee5", finish: "brillant" } },
  { name: "Lagune", skin: { body: "#0f8f8a", wing: "#ff7a2f", rims: "#f3eee5", nose: "#ff7a2f", finish: "satin" } },
  { name: "Minuit", skin: { body: "#16161c", wing: "#d4a63a", rims: "#d4a63a", nose: "#16161c", finish: "metal" } },
  { name: "Menthe", skin: { body: "#5fd6a4", wing: "#1d1a1f", rims: "#1d1a1f", nose: "#f3eee5", finish: "mat" } },
  { name: "Craie", skin: { body: "#f3eee5", wing: "#c8231e", rims: "#2a2a33", nose: "#1f4fd1", finish: "satin" } },
];

export const DEFAULT_SKIN: Skin = PRESETS[0].skin;

const STORAGE_KEY = "time-trial:skin";
const HEX = /^#[0-9a-f]{6}$/i;

export function loadSkin(): Skin {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Skin> | null;
    if (!saved) return { ...DEFAULT_SKIN };
    const skin = { ...DEFAULT_SKIN };
    for (const { key } of SKIN_ZONES) {
      const v = saved[key];
      if (typeof v === "string" && HEX.test(v)) skin[key] = v;
    }
    if (FINISHES.some((f) => f.id === saved.finish)) skin.finish = saved.finish!;
    return skin;
  } catch {
    return { ...DEFAULT_SKIN };
  }
}

export function saveSkin(skin: Skin) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(skin));
  } catch {
    /* ignoré : le skin reste pour la session */
  }
}

export const sameSkin = (a: Skin, b: Skin) =>
  SKIN_ZONES.every(({ key }) => a[key].toLowerCase() === b[key].toLowerCase()) && a.finish === b.finish;
