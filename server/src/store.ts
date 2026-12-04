/**
 * Accès à la base : toutes les requêtes SQL du serveur sont ici.
 */
import type { Db } from "./db.ts";

export interface Player {
  id: number;
  username: string;
  isAdmin: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  runId: number;
  username: string;
  timeMs: number;
  createdAt: string;
}

export interface StoredReplay {
  track: string;
  physics: string;
  timeMs: number;
  bytes: Buffer;
  username: string;
}

/** Donne ou retire le rôle d'administrateur ; renvoie le joueur, ou null s'il n'existe pas. */
export async function setAdmin(db: Db, username: string, isAdmin: boolean): Promise<Player | null> {
  const { rows } = await db.query<Player>(
    `UPDATE players SET is_admin = $2 WHERE lower(username) = lower($1)
     RETURNING id, username, is_admin AS "isAdmin"`,
    [username, isAdmin],
  );
  return rows[0] ?? null;
}

/** Erreur PostgreSQL de contrainte d'unicité. */
export const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === "23505";

export async function createPlayer(db: Db, username: string, tokenHash: string): Promise<Player> {
  const { rows } = await db.query<Player>(
    "INSERT INTO players (username, token_hash) VALUES ($1, $2) RETURNING id, username, is_admin AS \"isAdmin\"",
    [username, tokenHash],
  );
  return rows[0];
}

export async function findPlayerByTokenHash(db: Db, tokenHash: string): Promise<Player | null> {
  const { rows } = await db.query<Player>("SELECT id, username, is_admin AS \"isAdmin\" FROM players WHERE token_hash = $1", [tokenHash]);
  return rows[0] ?? null;
}

export async function trackId(db: Db, slug: string): Promise<number | null> {
  const { rows } = await db.query<{ id: number }>("SELECT id FROM tracks WHERE slug = $1", [slug]);
  return rows[0]?.id ?? null;
}

export async function personalBest(db: Db, playerId: number, track: number, physics: string): Promise<number | null> {
  const { rows } = await db.query<{ best: number | null }>(
    "SELECT min(time_ms) AS best FROM runs WHERE player_id = $1 AND track_id = $2 AND physics_version = $3",
    [playerId, track, physics],
  );
  return rows[0]?.best ?? null;
}

export async function insertRun(
  db: Db,
  run: { playerId: number; trackId: number; timeMs: number; replay: Buffer; physics: string },
): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO runs (player_id, track_id, time_ms, replay, physics_version)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [run.playerId, run.trackId, run.timeMs, run.replay, run.physics],
  );
  return rows[0].id;
}

/** Rang d'un temps parmi les meilleurs temps de chaque joueur (ex aequo = même rang). */
export async function rankOf(db: Db, track: number, physics: string, timeMs: number) {
  const { rows } = await db.query<{ faster: string; players: string }>(
    `WITH best AS (
       SELECT player_id, min(time_ms) AS time_ms FROM runs
       WHERE track_id = $1 AND physics_version = $2 GROUP BY player_id
     )
     SELECT count(*) FILTER (WHERE time_ms < $3) AS faster, count(*) AS players FROM best`,
    [track, physics, timeMs],
  );
  return { rank: Number(rows[0].faster) + 1, players: Number(rows[0].players) };
}

/** Meilleur tour de chaque joueur, du plus rapide au plus lent. */
export async function leaderboard(db: Db, track: number, physics: string, limit: number): Promise<LeaderboardEntry[]> {
  const { rows } = await db.query<{ id: number; username: string; time_ms: number; created_at: Date; rank: string }>(
    `WITH best AS (
       SELECT DISTINCT ON (player_id) id, player_id, time_ms, created_at
       FROM runs WHERE track_id = $1 AND physics_version = $2
       ORDER BY player_id, time_ms, created_at
     )
     SELECT best.id, p.username, best.time_ms, best.created_at,
            rank() OVER (ORDER BY best.time_ms) AS rank
     FROM best JOIN players p ON p.id = best.player_id
     ORDER BY best.time_ms, best.created_at
     LIMIT $3`,
    [track, physics, limit],
  );
  return rows.map((r) => ({
    rank: Number(r.rank),
    runId: r.id,
    username: r.username,
    timeMs: r.time_ms,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function replayOf(db: Db, runId: number): Promise<StoredReplay | null> {
  const { rows } = await db.query<{ slug: string; physics_version: string; time_ms: number; replay: Buffer | null; username: string }>(
    `SELECT t.slug, r.physics_version, r.time_ms, r.replay, p.username
     FROM runs r JOIN tracks t ON t.id = r.track_id JOIN players p ON p.id = r.player_id
     WHERE r.id = $1`,
    [runId],
  );
  const r = rows[0];
  if (!r?.replay) return null;
  return { track: r.slug, physics: r.physics_version, timeMs: r.time_ms, bytes: r.replay, username: r.username };
}
