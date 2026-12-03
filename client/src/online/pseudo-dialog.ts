/**
 * Fenêtre de choix du pseudo. Se résout avec la session créée, ou null si le joueur
 * préfère jouer sans pseudo (Échap ou « Jouer sans pseudo »).
 */
import { ApiError, type Api, type Session } from "./api";

const STYLE = `
  #pseudo-dialog { position: fixed; inset: 0; display: grid; place-items: center;
    background: rgba(5, 8, 16, .55); z-index: 20; font: 14px/1.5 ui-monospace, Menlo, Consolas, monospace; }
  #pseudo-dialog form { width: min(380px, calc(100% - 32px)); padding: 20px 22px; border-radius: 12px;
    background: #0f1524; color: #e8ecf5; box-shadow: 0 12px 40px rgba(0,0,0,.45); }
  #pseudo-dialog h2 { margin: 0 0 6px; font-size: 17px; }
  #pseudo-dialog p { margin: 0 0 14px; opacity: .75; }
  #pseudo-dialog input { width: 100%; box-sizing: border-box; padding: 9px 10px; border-radius: 8px;
    border: 1px solid #2a3350; background: #0b0f1a; color: inherit; font: inherit; }
  #pseudo-dialog input:focus { outline: 2px solid #3aa0ff; border-color: transparent; }
  #pseudo-dialog .error { min-height: 1.5em; margin: 6px 0 4px; color: #ff8a8a; }
  #pseudo-dialog .actions { display: flex; gap: 8px; justify-content: flex-end; }
  #pseudo-dialog button { padding: 8px 12px; border: 0; border-radius: 8px; cursor: pointer; font: inherit; }
  #pseudo-dialog button[type=submit] { background: #3aa0ff; color: #06101f; font-weight: 600; }
  #pseudo-dialog button[type=button] { background: transparent; color: #a9b4cc; }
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
    <form novalidate>
      <h2>Choisis ton pseudo</h2>
      <p>Tes tours seront envoyés au classement, après vérification par le serveur.</p>
      <input name="username" autocomplete="nickname" maxlength="16" placeholder="3 à 16 caractères : lettres, chiffres, - et _" />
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
      if (e.key === "Escape") close(null);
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
