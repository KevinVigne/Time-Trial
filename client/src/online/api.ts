/**
 * Appels à l'API du serveur. Toutes les erreurs deviennent des `ApiError` avec un message
 * prêt à afficher : `status` vaut 0 quand le serveur est injoignable.
 */
import type { Replay } from "@time-trial/shared/replay";

export interface Session {
  id: number;
  username: string;
  token: string;
  /** Renvoyé par le serveur à l'inscription ; toujours revérifié via /api/me au démarrage. */
  isAdmin?: boolean;
}

export interface RunResult {
  timeMs: number;
  personalBest: boolean;
  previousBestMs: number | null;
  bestMs: number;
  rank: number;
  players: number;
  runId: number | null;
}

export interface LeaderboardEntry {
  rank: number;
  runId: number;
  username: string;
  timeMs: number;
  createdAt: string;
}

export interface Leaderboard {
  track: string;
  /** Empreinte des règles du serveur : si elle diffère de celle du jeu, ses rejeux ne sont pas utilisables. */
  physics: string;
  entries: LeaderboardEntry[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export class Api {
  constructor(private baseUrl: string) {}

  private async request<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body) headers.set("content-type", "application/json");
    if (token) headers.set("authorization", `Bearer ${token}`);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    } catch {
      throw new ApiError("Serveur injoignable.", 0);
    }
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    if (!res.ok) throw new ApiError(body?.error ?? `Erreur ${res.status}.`, res.status, body?.code);
    return body as T;
  }

  async health(): Promise<boolean> {
    try {
      await this.request("/health");
      return true;
    } catch {
      return false;
    }
  }

  async register(username: string): Promise<Session> {
    return this.request<Session>("/api/players", { method: "POST", body: JSON.stringify({ username }) });
  }

  async me(token: string): Promise<{ id: number; username: string; isAdmin: boolean }> {
    return this.request("/api/me", {}, token);
  }

  async submitRun(token: string, replay: Replay): Promise<RunResult> {
    return this.request<RunResult>("/api/runs", { method: "POST", body: JSON.stringify({ replay }) }, token);
  }

  /** Classement d'un circuit, avec l'empreinte des règles du serveur. */
  async leaderboard(track: string, limit = 10): Promise<Leaderboard> {
    return this.request<Leaderboard>(`/api/tracks/${encodeURIComponent(track)}/leaderboard?limit=${limit}`);
  }

  /** Rejeu d'un tour du classement. */
  async replay(runId: number): Promise<{ username: string; replay: unknown }> {
    return this.request(`/api/runs/${runId}/replay`);
  }
}

const SESSION_KEY = "time-trial:session";

export function loadSession(): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as Session | null;
    return s && typeof s.token === "string" && typeof s.username === "string" ? s : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session | null) {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* stockage indisponible : la session dure le temps de la page */
  }
}
