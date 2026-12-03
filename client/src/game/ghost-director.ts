/**
 * Choix du fantôme : aucun, ton record (sur cet appareil), le record du circuit, ou un
 * joueur du classement. Le choix est gardé d'une partie à l'autre.
 *
 * Tant que le joueur n'a rien choisi, on prend son record s'il en a un, sinon le record
 * du circuit : un nouveau joueur a ainsi tout de suite quelqu'un à suivre.
 *
 * Un joueur du classement est mémorisé par son pseudo, pas par son tour : quand il
 * s'améliore, on suit automatiquement son nouveau meilleur tour.
 */
import type * as THREE from "three";
import { isReplay, type Replay } from "@time-trial/shared/replay";
import { simulateRun } from "@time-trial/shared/simulate";
import type { Track } from "@time-trial/shared/track";
import { ApiError, type Api, type Leaderboard, type LeaderboardEntry } from "../online/api";
import type { BestRun } from "./best-run";
import { Ghost } from "./ghost";
import { GhostMenu, type GhostOption } from "./ghost-menu";

export type GhostKey = "none" | "local" | "record" | `player:${string}`;

/** Fantôme en piste, avec ce qu'il faut pour l'afficher et calculer les écarts. */
export interface ActiveGhost {
  key: GhostKey;
  /** Nom affiché au-dessus de la voiture. */
  label: string;
  /** Pour le HUD : « ton record », « Pilote (record du circuit) »… */
  description: string;
  timeMs: number;
  /** Temps de passage du fantôme à chaque checkpoint (écart affiché au joueur). */
  splits: number[];
}

interface Deps {
  api: Api;
  track: Track;
  trackSlug: string;
  /** Empreinte des règles du jeu : un rejeu fait avec d'autres règles ne suivrait pas la même trajectoire. */
  rules: string;
  scene: THREE.Scene;
  localBest(): BestRun | null;
  username(): string | null;
}

/** Lignes du classement proposées en plus du record (touches 3 à 9). */
const MAX_PLAYERS = 7;
/** On ne recharge pas le classement plus souvent, sauf après un envoi de tour. */
const BOARD_REFRESH_MS = 15_000;

export class GhostDirector {
  readonly menu: GhostMenu;
  /** Touche G : masque le fantôme sans changer le choix. */
  visible = true;

  private ghost: Ghost | null = null;
  private ghostLoading: Promise<Ghost> | null = null;
  private board: Leaderboard | null = null;
  private boardError = "";
  private boardFetchedAt = 0;
  private chosen: GhostKey | null;
  private active: ActiveGhost | null = null;
  private status = "";
  /** Pas chronométrés depuis le départ du tour en cours (pour qu'un fantôme en retard rattrape). */
  private runSteps = 0;
  /** Un changement de fantôme demandé pendant un tour attend le prochain départ. */
  private pendingApply = false;
  /** Numéro de la dernière demande : une réponse arrivée trop tard est ignorée. */
  private request = 0;
  private replays = new Map<number, Replay>();
  private splits = new Map<number, number[]>();
  private readonly storageKey: string;

  constructor(private deps: Deps) {
    this.storageKey = `time-trial:ghost:${deps.trackSlug}`;
    this.chosen = this.loadChoice();
    this.menu = new GhostMenu((key) => this.select(key as GhostKey));
  }

  /** Démarrage : affiche tout de suite le record local, puis interroge le serveur. */
  async start() {
    await this.apply();
    await this.refreshBoard(true);
  }

  // --- Cycle de jeu -------------------------------------------------------

  /** À appeler à chaque pas chronométré du joueur. */
  step() {
    this.runSteps++;
    this.ghost?.step();
  }

  /** Nouvelle tentative : fantôme sur la ligne, classement rafraîchi si besoin. */
  restart() {
    this.runSteps = 0;
    this.ghost?.restart();
    if (this.pendingApply) {
      this.pendingApply = false;
      void this.apply();
    }
    void this.refreshBoard();
  }

  /** Le joueur vient de battre son record local. */
  localBestChanged() {
    if (this.effectiveKey() === "local" || this.active === null) this.applyWhenOnLine();
    else this.render();
  }

  /** Après un envoi de tour : le classement a pu changer. */
  boardChanged() {
    void this.refreshBoard(true);
  }

  /** `onLine` : la voiture attend le départ, le menu est affiché. */
  update(onLine: boolean) {
    this.menu.setVisible(onLine);
    if (!this.ghost) return;
    this.ghost.update();
    this.ghost.view.group.visible = this.visible && this.active !== null;
  }

  get current(): ActiveGhost | null {
    return this.active;
  }

  /** Touches 0 à 9. */
  selectDigit(digit: number) {
    this.menu.selectDigit(digit);
  }

  // --- Choix ----------------------------------------------------------------

  select(key: GhostKey) {
    this.chosen = key;
    this.saveChoice(key);
    this.applyWhenOnLine();
  }

  private applyWhenOnLine() {
    if (this.runSteps > 0) {
      this.pendingApply = true; // jamais de changement de fantôme en plein tour
      this.render();
    } else {
      void this.apply();
    }
  }

  /** Le choix du joueur, ou à défaut : son record, puis le record du circuit. */
  private effectiveKey(): GhostKey {
    if (this.chosen) return this.chosen;
    if (this.deps.localBest()) return "local";
    if (this.usableBoard()?.entries.length) return "record";
    return "none";
  }

  /** Classement exploitable : chargé, et fait avec les mêmes règles que le jeu. */
  private usableBoard(): Leaderboard | null {
    return this.board && this.board.physics === this.deps.rules ? this.board : null;
  }

  private entryFor(key: GhostKey): LeaderboardEntry | null {
    const entries = this.usableBoard()?.entries ?? [];
    if (key === "record") return entries[0] ?? null;
    if (key.startsWith("player:")) {
      const name = key.slice("player:".length).toLowerCase();
      return entries.find((e) => e.username.toLowerCase() === name) ?? null;
    }
    return null;
  }

  private isMe(entry: LeaderboardEntry) {
    return entry.username.toLowerCase() === this.deps.username()?.toLowerCase();
  }

  /** Charge le fantôme correspondant au choix et le met en piste. */
  private async apply() {
    const id = ++this.request;
    const key = this.effectiveKey();
    this.status = "";
    let next: { ghost: ActiveGhost; replay: Replay } | null = null;
    try {
      next = await this.resolve(key);
      this.status = "";
    } catch (err) {
      this.status = err instanceof ApiError ? err.message : "Fantôme indisponible.";
    }
    if (id !== this.request) return; // un autre choix est arrivé entre-temps

    const ghost = next ? await this.ensureGhost() : this.ghost;
    if (id !== this.request) return;
    this.active = next?.ghost ?? null;
    ghost?.setReplay(next?.replay ?? null, next?.ghost.label ?? "", this.runSteps);
    if (!next && key !== "none" && !this.status) {
      const online = key !== "local";
      this.status =
        online && this.boardError
          ? `Fantôme indisponible : ${this.boardError}.`
          : online
            ? "Ce fantôme n'est pas disponible pour le moment."
            : "Pas encore de record sur cet appareil.";
    }
    this.render();
  }

  private async resolve(key: GhostKey): Promise<{ ghost: ActiveGhost; replay: Replay } | null> {
    if (key === "none") return null;
    if (key === "local") {
      const best = this.deps.localBest();
      if (!best) return null;
      return {
        replay: best.replay,
        ghost: { key, label: "Ton record", description: "ton record", timeMs: best.timeMs, splits: best.splits },
      };
    }
    const entry = this.entryFor(key);
    if (!entry) return null;
    this.status = `Chargement du fantôme de ${entry.username}…`;
    this.render();
    const replay = await this.fetchReplay(entry.runId);
    const splits = await this.splitsOf(entry.runId, replay);
    const who = this.isMe(entry) ? `${entry.username} (toi)` : entry.username;
    return {
      replay,
      ghost: {
        key,
        label: entry.username,
        description: key === "record" ? `${who}, record du circuit` : `${who}, ${entry.rank}e`,
        timeMs: entry.timeMs,
        splits,
      },
    };
  }

  private async fetchReplay(runId: number): Promise<Replay> {
    const cached = this.replays.get(runId);
    if (cached) return cached;
    const { replay } = await this.deps.api.replay(runId);
    if (!isReplay(replay) || replay.physics !== this.deps.rules) {
      throw new ApiError("Ce fantôme a été enregistré avec d'autres règles : recharge la page.", 409);
    }
    this.replays.set(runId, replay);
    return replay;
  }

  /**
   * Temps de passage du fantôme aux checkpoints, pour afficher l'écart pendant le tour.
   * Le serveur ne les stocke pas : on rejoue le tour une fois, sans affichage (~0,2 s).
   */
  private async splitsOf(runId: number, replay: Replay): Promise<number[]> {
    const cached = this.splits.get(runId);
    if (cached) return cached;
    const result = await simulateRun(this.deps.track, replay);
    this.splits.set(runId, result.state.splits);
    return result.state.splits;
  }

  /** Crée le fantôme une seule fois, même si plusieurs demandes arrivent en même temps. */
  private ensureGhost(): Promise<Ghost> {
    this.ghostLoading ??= Ghost.create(this.deps.track).then((ghost) => {
      this.ghost = ghost;
      this.deps.scene.add(ghost.view.group);
      return ghost;
    });
    return this.ghostLoading;
  }

  // --- Classement -----------------------------------------------------------

  async refreshBoard(force = false) {
    if (!force && performance.now() - this.boardFetchedAt < BOARD_REFRESH_MS) return;
    this.boardFetchedAt = performance.now();
    const before = this.entryFor(this.effectiveKey())?.runId;
    try {
      this.board = await this.deps.api.leaderboard(this.deps.trackSlug, MAX_PLAYERS + 1);
      this.boardError =
        this.board.physics === this.deps.rules ? "" : "Le serveur utilise d'autres règles : recharge la page.";
    } catch (err) {
      this.boardError = err instanceof ApiError && err.status === 0 ? "serveur injoignable" : "classement indisponible";
    }
    // Le fantôme suivi a changé de tour (nouveau record du circuit, joueur qui s'améliore…).
    const after = this.entryFor(this.effectiveKey())?.runId;
    const key = this.effectiveKey();
    if (before !== after || (key !== "none" && this.active === null)) this.applyWhenOnLine();
    else this.render();
  }

  // --- Affichage --------------------------------------------------------------

  private options(): GhostOption[] {
    const best = this.deps.localBest();
    const board = this.usableBoard();
    const entries = board?.entries ?? [];
    const unavailable = this.boardError || "personne n'a encore de temps validé";
    const record = entries[0];
    const options: GhostOption[] = [
      { key: "none", title: "Aucun fantôme", detail: "rouler seul", timeMs: null, available: true },
      {
        key: "local",
        title: "Ton record",
        detail: "sur cet appareil",
        timeMs: best?.timeMs ?? null,
        available: best !== null,
        note: "boucle un tour pour l'enregistrer",
      },
      {
        key: "record",
        title: "Record du circuit",
        detail: record ? `${record.username}${this.isMe(record) ? " (toi)" : ""}` : "",
        timeMs: record?.timeMs ?? null,
        available: record !== undefined,
        note: unavailable,
      },
    ];
    for (const entry of entries.slice(1, MAX_PLAYERS + 1)) {
      options.push({
        key: `player:${entry.username}`,
        title: `${entry.rank}e · ${entry.username}${this.isMe(entry) ? " (toi)" : ""}`,
        detail: "classement en ligne",
        timeMs: entry.timeMs,
        available: true,
      });
    }
    return options;
  }

  private render() {
    let status = this.status;
    if (this.pendingApply) status = "Changement au prochain départ (R).";
    else if (this.chosen?.startsWith("player:") && !this.entryFor(this.chosen) && this.usableBoard()) {
      status = `${this.chosen.slice("player:".length)} n'est plus dans le classement affiché.`;
    }
    this.menu.render(this.options(), this.active?.key ?? this.chosen ?? "none", status);
  }

  // --- Mémorisation du choix ------------------------------------------------

  private loadChoice(): GhostKey | null {
    try {
      const v = localStorage.getItem(this.storageKey);
      return v === "none" || v === "local" || v === "record" || v?.startsWith("player:") ? (v as GhostKey) : null;
    } catch {
      return null;
    }
  }

  private saveChoice(key: GhostKey) {
    try {
      localStorage.setItem(this.storageKey, key);
    } catch {
      /* stockage indisponible : le choix dure le temps de la page */
    }
  }
}
