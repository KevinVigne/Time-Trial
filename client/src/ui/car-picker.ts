import type { CarModel } from "../game/car-models";
import { FINISHES, PRESETS, SKIN_ZONES, sameSkin, type Skin } from "../game/skin";

/**
 * Choix de la voiture : modèle, livrées toutes prêtes, couleur par zone, finition.
 * Utilisé par le menu d'accueil et par l'onglet Voiture des options ; styles dans
 * options-menu.css (classes om-*). Tout s'applique en direct.
 */

export interface CarActions {
  models: readonly CarModel[];
  model(): CarModel;
  setModel(model: CarModel): void;
  skin(): Skin;
  setSkin(skin: Skin): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", parent?: HTMLElement) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  parent?.appendChild(node);
  return node;
}

/** Construit le sélecteur dans `panel` ; renvoie une fonction qui le remet à jour. */
export function buildCarPicker(panel: HTMLElement, car: CarActions): () => void {
  const models = el("section", "om-section", panel);
  el("h3", "", models).textContent = "Modèle";
  const modelList = el("div", "om-choices", models);
  modelList.setAttribute("role", "radiogroup");
  const modelButtons = car.models.map((model) => {
    const b = el("button", "om-choice", modelList);
    b.type = "button";
    b.setAttribute("role", "radio");
    el("strong", "", b).textContent = model.label;
    el("small", "", b).textContent = model.credit;
    b.addEventListener("click", () => {
      car.setModel(model);
      refresh();
    });
    return { model, b };
  });

  const presets = el("section", "om-section", panel);
  el("h3", "", presets).textContent = "Livrées";
  const presetList = el("div", "om-presets", presets);
  const presetButtons = PRESETS.map((preset) => {
    const b = el("button", "om-preset", presetList);
    b.type = "button";
    const swatch = el("span", "om-swatch", b);
    swatch.style.background = `linear-gradient(135deg, ${preset.skin.body} 0 55%, ${preset.skin.wing} 55% 78%, ${preset.skin.nose} 78%)`;
    el("span", "", b).textContent = preset.name;
    b.addEventListener("click", () => {
      car.setSkin({ ...preset.skin });
      refresh();
    });
    return { preset, b };
  });

  const colors = el("section", "om-section", panel);
  el("h3", "", colors).textContent = "Couleurs";
  const pickers = SKIN_ZONES.map(({ key, label }) => {
    const row = el("label", "om-row om-color", colors);
    el("span", "", row).textContent = label;
    const input = el("input", "", row);
    input.type = "color";
    input.addEventListener("input", () => {
      car.setSkin({ ...car.skin(), [key]: input.value });
      refresh();
    });
    return { key, input };
  });

  const finishes = el("section", "om-section", panel);
  el("h3", "", finishes).textContent = "Finition";
  const finishBar = el("div", "om-segments", finishes);
  finishBar.setAttribute("role", "radiogroup");
  const finishButtons = FINISHES.map((finish) => {
    const b = el("button", "om-segment", finishBar);
    b.type = "button";
    b.setAttribute("role", "radio");
    b.textContent = finish.label;
    b.addEventListener("click", () => {
      car.setSkin({ ...car.skin(), finish: finish.id });
      refresh();
    });
    return { finish, b };
  });

  const refresh = () => {
    const model = car.model();
    const skin = car.skin();
    for (const { model: m, b } of modelButtons) b.setAttribute("aria-checked", String(m.id === model.id));
    for (const { preset, b } of presetButtons) b.classList.toggle("selected", sameSkin(preset.skin, skin));
    for (const { key, input } of pickers) if (input.value.toLowerCase() !== skin[key].toLowerCase()) input.value = skin[key];
    for (const { finish, b } of finishButtons) b.setAttribute("aria-checked", String(finish.id === skin.finish));
  };
  refresh();
  return refresh;
}
