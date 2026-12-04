/**
 * Fenêtre de choix du pseudo. Se résout avec la session créée, ou null si le joueur
 * préfère jouer sans pseudo (Échap ou « Jouer sans pseudo »).
 */
import { ApiError, type Api, type Session } from "./api";

const STYLE = `
  #pseudo-dialog { position: fixed; inset: 0; display: grid; place-items: center; z-index: 20;
    background: rgba(15, 23, 38, 0.35); }
  #pseudo-dialog form { width: min(400px, calc(100% - 32px)); padding: 22px 24px; box-sizing: border-box;
    box-shadow: 0 18px 50px rgba(15, 23, 38, 0.35); }
  #pseudo-dialog h2 { margin: 0 0 6px; font: italic 700 34px/1 var(--font-display); }
  #pseudo-dialog p { margin: 0 0 16px; font-size: 14px; line-height: 1.5; color: var(--text-2); }
  #pseudo-dialog label { display: block; margin-bottom: 6px; font-size: 13px; font-weight: 600; }
  #pseudo-dialog input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px;
    border: 1px solid var(--line); background: rgba(245, 241, 232, 0.06); color: var(--text);
    font: 15px var(--font-ui); }
  #pseudo-dialog input::placeholder { color: var(--text-2); opacity: .8; }
  #pseudo-dialog input:focus { outline: 2px solid var(--accent); border-color: transparent; }
  #pseudo-dialog .error { min-height: 1.5em; margin: 8px 0 6px; font-size: 13px; color: var(--danger); }
  #pseudo-dialog .actions { display: flex; gap: 8px; justify-content: flex-end; }
  #pseudo-dialog button { min-height: 40px; padding: 8px 14px; border: 0; border-radius: 8px; cursor: pointer;
    font: 600 14px var(--font-ui); }
  #pseudo-dialog button[type=submit] { background: var(--accent); color: var(--accent-ink); }
  #pseudo-dialog button[type=button] { background: transparent; color: var(--text-2); }
  #pseudo-dialog button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  #pseudo-dialog button:disabled { opacity: .6; cursor: wait; }
`;

let open = false;

export function choosePseudo(api: Api): Promise<Session | null> {
  if (open) return Promise.resolve(null);
  open = true;

  const style = document.createElement("style");
  style.textContent = STYLE;
  const overlay = document.createElement("div");
  overlay.id = "pseudo-dialog";
  overlay.innerHTML = `
    <form class="panel" novalidate>
      <h2>Choisis ton pseudo</h2>
      <p>Tes tours seront envoyés au classement, après vérification par le serveur.</p>
      <label for="pseudo-field">Pseudo</label>
      <input id="pseudo-field" name="username" autocomplete="nickname" maxlength="16" placeholder="3 à 16 caractères : lettres, chiffres, - et _" />
      <div class="error" role="alert"></div>
      <div class="actions">
        <button type="button">Jouer sans pseudo</button>
        <button type="submit">Valider</button>
      </div>
    </form>`;
  document.head.appendChild(style);
  document.body.appendChild(overlay);

  const form = overlay.querySelector("form")!;
  const field = overlay.querySelector("input")!;
  const error = overlay.querySelector<HTMLDivElement>(".error")!;
  const submit = overlay.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const skip = overlay.querySelector<HTMLButtonElement>("button[type=button]")!;
  field.focus();

  return new Promise((resolve) => {
    const close = (session: Session | null) => {
      overlay.remove();
      style.remove();
      open = false;
      resolve(session);
    };
    skip.addEventListener("click", () => close(null));
    overlay.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation(); // Échap ferme cette fenêtre, pas le menu d'options derrière
        close(null);
      }
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const username = field.value.trim();
      if (!/^[A-Za-z0-9_-]{3,16}$/.test(username)) {
        error.textContent = "3 à 16 caractères : lettres, chiffres, - et _.";
        return;
      }
      submit.disabled = true;
      error.textContent = "";
      try {
        close(await api.register(username));
      } catch (err) {
        error.textContent = err instanceof ApiError ? err.message : "Erreur inattendue.";
        submit.disabled = false;
        field.focus();
      }
    });
  });
}
