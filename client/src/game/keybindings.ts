/**
 * Touches modifiables, jusqu'à trois par action, mémorisées dans le navigateur.
 *
 * Les touches sont désignées par `KeyboardEvent.code` : la position physique sur le
 * clavier, pas la lettre imprimée. « KeyW » est la touche Z d'un clavier AZERTY et W d'un
 * QWERTY ; l'affichage traduit ce code dans la disposition du joueur quand le navigateur
 * le permet (Chrome, Edge, Opera).
 *
 * Échap (menu) et les chiffres (choix du fantôme) ne sont pas modifiables : impossible
 * ainsi de se retrouver sans moyen d'ouvrir le menu.
 */

export const ACTIONS = [
  { id: "accelerate", label: "Accélérer", group: "Conduite" },
  { id: "brake", label: "Freiner, reculer", group: "Conduite" },
  { id: "left", label: "Tourner à gauche", group: "Conduite" },
  { id: "right", label: "Tourner à droite", group: "Conduite" },
  { id: "respawn", label: "Repartir du checkpoint", group: "Jeu" },
  { id: "restart", label: "Recommencer", group: "Jeu" },
  { id: "camera", label: "Changer de caméra", group: "Jeu" },
  { id: "ghost", label: "Afficher le fantôme", group: "Jeu" },
  { id: "pseudo", label: "Choisir un pseudo", group: "Jeu" },
  { id: "tuning", label: "Réglages de conduite (admin)", group: "Jeu" },
] as const;

export type Action = (typeof ACTIONS)[number]["id"];
export const SLOTS = 3;

/** Touches réservées, qu'on ne peut pas attribuer. */
export const RESERVED = new Set([
  "Escape",
  ...Array.from({ length: 10 }, (_, i) => `Digit${i}`),
  ...Array.from({ length: 10 }, (_, i) => `Numpad${i}`),
]);

const DEFAULTS: Record<Action, string[]> = {
  accelerate: ["ArrowUp", "KeyW"],
  brake: ["ArrowDown", "KeyS", "Space"],
  left: ["ArrowLeft", "KeyA"],
  right: ["ArrowRight", "KeyD"],
  respawn: ["Backspace", "Enter"],
  restart: ["KeyR"],
  camera: ["KeyC"],
  ghost: ["KeyG"],
  pseudo: ["KeyP"],
  tuning: ["KeyT"],
};

const STORAGE_KEY = "time-trial:keys";

export class KeyBindings {
  private map: Record<Action, string[]> = structuredClone(DEFAULTS);
  private listeners = new Set<() => void>();

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Record<Action, unknown>> | null;
      if (saved) {
        for (const { id } of ACTIONS) {
          const keys = saved[id];
          if (Array.isArray(keys)) {
            this.map[id] = keys.filter((k): k is string => typeof k === "string" && !RESERVED.has(k)).slice(0, SLOTS);
          }
        }
      }
    } catch {
      /* stockage indisponible ou invalide : touches par défaut */
    }
  }

  keys(action: Action): readonly string[] {
    return this.map[action];
  }

  /** Action liée à une touche, s'il y en a une. */
  actionOf(code: string): Action | null {
    for (const { id } of ACTIONS) if (this.map[id].includes(code)) return id;
    return null;
  }

  /**
   * Attribue une touche à un emplacement. Si elle servait déjà ailleurs, elle y est retirée :
   * une touche ne commande qu'une action. Renvoie l'action qui l'a perdue, le cas échéant.
   */
  assign(action: Action, slot: number, code: string): Action | null {
    if (RESERVED.has(code)) return null;
    const previous = this.actionOf(code);
    if (previous) this.map[previous] = this.map[previous].filter((k) => k !== code);
    const keys = [...this.map[action]];
    keys[Math.min(slot, keys.length)] = code;
    this.map[action] = keys.filter(Boolean).slice(0, SLOTS);
    this.changed();
    return previous && previous !== action ? previous : null;
  }

  clear(action: Action, slot: number) {
    this.map[action] = this.map[action].filter((_, i) => i !== slot);
    this.changed();
  }

  reset() {
    this.map = structuredClone(DEFAULTS);
    this.changed();
  }

  onChange(listener: () => void) {
    this.listeners.add(listener);
  }

  private changed() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.map));
    } catch {
      /* ignoré */
    }
    this.listeners.forEach((l) => l());
  }
}

// --- Noms des touches à l'écran ---

const NAMES: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Space: "Espace",
  Enter: "Entrée",
  Tab: "Tab",
  Backspace: "Retour arrière",
  ShiftLeft: "Maj gauche",
  ShiftRight: "Maj droite",
  ControlLeft: "Ctrl gauche",
  ControlRight: "Ctrl droite",
  AltLeft: "Alt",
  AltRight: "Alt Gr",
  CapsLock: "Verr. maj",
};

let layout: Map<string, string> | null = null;
/** Charge la disposition du clavier (Chrome, Edge, Opera) pour afficher Z au lieu de W en AZERTY. */
export async function loadKeyboardLayout() {
  const kb = (navigator as Navigator & { keyboard?: { getLayoutMap(): Promise<Map<string, string>> } }).keyboard;
  try {
    if (kb) layout = await kb.getLayoutMap();
  } catch {
    /* indisponible : on affiche les noms QWERTY */
  }
}

export function keyName(code: string): string {
  if (NAMES[code]) return NAMES[code];
  const printed = layout?.get(code);
  if (printed && printed.trim()) return printed.toUpperCase();
  const m = /^(?:Key|Digit)(.)$/.exec(code);
  if (m) return m[1];
  if (code.startsWith("Numpad")) return `Pavé ${code.slice(6)}`;
  return code;
}
