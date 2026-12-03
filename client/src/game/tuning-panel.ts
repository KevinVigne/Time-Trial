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
 * Panneau de réglages en direct : touche T pour l'ouvrir ou le fermer.
 * Les sliders modifient `tuning`, relu par la physique à chaque pas.
 */
export function createTuningPanel() {
  const panel = document.createElement("div");
  panel.id = "tuning-panel";
  panel.hidden = true;

  const header = document.createElement("div");
  header.className = "tp-header";
  header.innerHTML = "<strong>Réglages de conduite</strong><span>T pour fermer</span>";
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
    #tuning-panel { position: fixed; top: 12px; right: 12px; width: 320px; max-height: calc(100% - 24px);
      display: flex; flex-direction: column; color: #e8ecf5; background: rgba(11,15,26,.88);
      border-radius: 10px; font: 12px/1.4 ui-monospace, Menlo, Consolas, monospace; z-index: 10; }
    #tuning-panel[hidden] { display: none; }
    .tp-header { display: flex; justify-content: space-between; padding: 10px 12px; border-bottom: 1px solid #2a3350; }
    .tp-header span { opacity: .6; }
    .tp-body { overflow-y: auto; padding: 4px 12px 8px; }
    .tp-body h3 { margin: 12px 0 4px; font-size: 12px; color: #7fb2ff; text-transform: uppercase; letter-spacing: .06em; }
    .tp-row { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; margin: 6px 0; }
    .tp-row input { grid-column: 1 / -1; width: 100%; }
    .tp-row.changed span { color: #ffd166; }
    .tp-footer { display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid #2a3350; }
    .tp-footer button { flex: 1; padding: 6px; border: 0; border-radius: 6px; background: #2a3350; color: inherit; cursor: pointer; font: inherit; }
    .tp-footer button:hover { background: #3a4670; }
  `;
  document.head.appendChild(style);
  document.body.appendChild(panel);

  window.addEventListener("keydown", (e) => {
    if (e.code === "KeyT" && !e.repeat) panel.hidden = !panel.hidden;
  });
}
