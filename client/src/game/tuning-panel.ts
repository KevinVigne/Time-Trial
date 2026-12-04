import { TUNING_PARAMS, applyTuning, changedTuning, resetTuning, tuning } from "@time-trial/shared/tuning";

const STORAGE_KEY = "time-trial:tuning";

/** Recharge les réglages sauvegardés (silencieux si le stockage est indisponible). */
export function loadSavedTuning() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) applyTuning(JSON.parse(raw));
  } catch {
    /* stockage indisponible ou JSON invalide : on garde les valeurs par défaut */
  }
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(changedTuning()));
  } catch {
    /* ignoré */
  }
}

/**
 * Panneau de réglages en direct (touche T par défaut), réservé à l'administrateur.
 * Les sliders modifient `tuning`, relu par la physique à chaque pas.
 *
 * Pour les autres joueurs, le panneau ne s'ouvre pas et la voiture roule avec les réglages
 * par défaut, même si d'anciens réglages sont gardés dans le navigateur. De toute façon,
 * un tour fait avec des réglages modifiés n'est jamais envoyé au classement.
 */
export function createTuningPanel() {
  const panel = document.createElement("div");
  panel.id = "tuning-panel";
  panel.className = "panel";
  panel.hidden = true;

  const header = document.createElement("div");
  header.className = "tp-header";
  header.innerHTML = "<strong>Réglages de conduite</strong><span>Admin · Échap pour fermer</span>"; // texte fixe
  panel.appendChild(header);

  const body = document.createElement("div");
  body.className = "tp-body";
  panel.appendChild(body);

  const refreshers: Array<() => void> = [];
  let group = "";
  for (const p of TUNING_PARAMS) {
    if (p.group !== group) {
      group = p.group;
      const h = document.createElement("h3");
      h.textContent = group;
      body.appendChild(h);
    }
    const row = document.createElement("label");
    row.className = "tp-row";
    const name = document.createElement("span");
    name.textContent = p.label;
    const out = document.createElement("output");
    const input = document.createElement("input");
    input.type = "range";
    input.min = String(p.min);
    input.max = String(p.max);
    input.step = String(p.step);

    const key = p.key as keyof typeof tuning;
    const refresh = () => {
      input.value = String(tuning[key]);
      out.textContent = String(Number(tuning[key].toFixed(3)));
      row.classList.toggle("changed", tuning[key] !== p.value);
    };
    input.addEventListener("input", () => {
      tuning[key] = Number(input.value);
      refresh();
      save();
    });
    // Rend la main au jeu : sinon les flèches continueraient de bouger le slider.
    input.addEventListener("change", () => input.blur());
    refreshers.push(refresh);
    refresh();

    row.append(name, out, input);
    body.appendChild(row);
  }

  const footer = document.createElement("div");
  footer.className = "tp-footer";
  const copy = document.createElement("button");
  copy.textContent = "Copier les valeurs";
  copy.addEventListener("click", async () => {
    const json = JSON.stringify(changedTuning(), null, 2);
    try {
      await navigator.clipboard.writeText(json);
      copy.textContent = "Copié !";
    } catch {
      window.prompt("Copie ces valeurs :", json);
    }
    setTimeout(() => (copy.textContent = "Copier les valeurs"), 1500);
    copy.blur();
  });
  const reset = document.createElement("button");
  reset.textContent = "Réinitialiser";
  reset.addEventListener("click", () => {
    resetTuning();
    refreshers.forEach((r) => r());
    save();
    reset.blur();
  });
  footer.append(copy, reset);
  panel.appendChild(footer);

  const style = document.createElement("style");
  style.textContent = `
    #tuning-panel { position: fixed; top: 16px; right: 16px; width: 330px; max-height: calc(100% - 32px);
      display: flex; flex-direction: column; font-size: 12.5px; line-height: 1.4; z-index: 10; }
    #tuning-panel[hidden] { display: none; }
    .tp-header { display: flex; justify-content: space-between; align-items: baseline; padding: 12px 14px 8px;
      border-bottom: 1px solid var(--line); }
    .tp-header strong { font: italic 700 22px/1 var(--font-display); }
    .tp-header span { color: var(--text-2); font-size: 12px; }
    .tp-body { overflow-y: auto; padding: 4px 14px 10px; }
    .tp-body h3 { margin: 14px 0 4px; font-size: 11px; color: var(--accent); text-transform: uppercase; letter-spacing: .1em; }
    .tp-row { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; margin: 6px 0; }
    .tp-row output { font-variant-numeric: tabular-nums; color: var(--text-2); }
    .tp-row input { grid-column: 1 / -1; width: 100%; accent-color: var(--accent); }
    .tp-row.changed span, .tp-row.changed output { color: var(--accent); }
    .tp-footer { display: flex; gap: 8px; padding: 10px 14px 12px; border-top: 1px solid var(--line); }
    .tp-footer button { flex: 1; min-height: 34px; border: 0; border-radius: 8px; background: rgba(245, 241, 232, 0.1);
      color: var(--text); cursor: pointer; font: 600 12.5px var(--font-ui); }
    .tp-footer button:hover { background: rgba(245, 241, 232, 0.18); }
    .tp-footer button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  `;
  document.head.appendChild(style);
  document.body.appendChild(panel);

  let allowed = false;
  const refreshAll = () => refreshers.forEach((r) => r());

  return {
    get isOpen() {
      return !panel.hidden;
    },
    get allowed() {
      return allowed;
    },
    /** Administrateur ou non : sans droit, panneau fermé et réglages par défaut. */
    setAllowed(on: boolean) {
      if (on === allowed) return;
      allowed = on;
      if (on) loadSavedTuning();
      else {
        resetTuning(); // les réglages sauvegardés restent dans le navigateur, pour l'admin
        panel.hidden = true;
      }
      refreshAll();
    },
    open() {
      if (allowed) panel.hidden = false;
    },
    close() {
      panel.hidden = true;
    },
    toggle() {
      if (allowed) panel.hidden = !panel.hidden;
    },
  };
}
