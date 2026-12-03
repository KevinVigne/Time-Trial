/**
 * Routes de l'API. `buildApp` ne démarre rien : index.ts écoute le port, les tests
 * appellent les routes directement (`app.inject`).
 */
import cors from "@fastify/cors";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { getTrackInfo } from "@time-trial/shared/tracks";
import { physicsVersion } from "@time-trial/shared/version";
import { REPLAY_VERSION, type Replay } from "@time-trial/shared/replay";
import { bearerToken, hashToken, newToken, USERNAME_PATTERN } from "./auth.ts";
import type { Db } from "./db.ts";
import * as store from "./store.ts";
import { trackFor, validateReplay } from "./validation.ts";

export interface AppOptions {
  db: Db;
  corsOrigin?: string;
  logger?: boolean;
}

/** Renvoie le joueur identifié par son jeton, ou répond 401. */
async function requirePlayer(db: Db, request: FastifyRequest, reply: FastifyReply) {
  const token = bearerToken(request.headers.authorization);
  const player = token ? await store.findPlayerByTokenHash(db, hashToken(token)) : null;
  if (!player) {
    await reply.code(401).send({ code: "unauthorized", error: "Pseudo inconnu : choisis un pseudo pour envoyer tes temps." });
    return null;
  }
  return player;
}

export async function buildApp({ db, corsOrigin = "http://localhost:5173", logger = false }: AppOptions) {
  // 256 ko : un tour de 5 minutes pèse ~72 ko en base64.
  const app = Fastify({ logger, bodyLimit: 256 * 1024 });
  await app.register(cors, { origin: corsOrigin });

  // Vérifie que l'API et la base répondent.
  app.get("/health", async () => {
    await db.query("SELECT 1");
    return { status: "ok" };
  });

  app.get("/api/tracks", async () => {
    const { rows } = await db.query<{ slug: string; name: string }>("SELECT slug, name FROM tracks ORDER BY id");
    return rows.filter((t) => getTrackInfo(t.slug)).map((t) => ({ ...t, physics: physicsVersion(trackFor(t.slug)!) }));
  });

  // Inscription : un pseudo libre contre un jeton, à garder côté client.
  app.post<{ Body: { username?: unknown } }>("/api/players", async (request, reply) => {
    const raw = request.body?.username;
    const username = typeof raw === "string" ? raw.trim() : "";
    if (!USERNAME_PATTERN.test(username)) {
      return reply.code(400).send({
        code: "invalid_username",
        error: "Pseudo invalide : 3 à 16 caractères, lettres, chiffres, - et _.",
      });
    }
    const token = newToken();
    try {
      const player = await store.createPlayer(db, username, hashToken(token));
      return reply.code(201).send({ ...player, token });
    } catch (err) {
      if (store.isUniqueViolation(err)) {
        return reply.code(409).send({ code: "username_taken", error: `Le pseudo « ${username} » est déjà pris.` });
      }
      throw err;
    }
  });

  // Qui suis-je ? Permet au client de vérifier que son jeton est toujours valable.
  app.get("/api/me", async (request, reply) => {
    const player = await requirePlayer(db, request, reply);
    return player ?? reply;
  });

  // Envoi d'un tour : rejoué par le serveur, classé s'il bat le record du joueur.
  app.post<{ Body: { replay?: unknown } }>("/api/runs", async (request, reply) => {
    const player = await requirePlayer(db, request, reply);
    if (!player) return reply;

    const validation = await validateReplay(request.body?.replay);
    if (!validation.ok) {
      const { status, code, error } = validation;
      return reply.code(status).send({ code, error });
    }
    const { replay, physics } = validation;
    const timeMs = Math.floor(validation.timeMs);
    const track = await store.trackId(db, replay.track);
    if (track === null) return reply.code(404).send({ code: "unknown_track", error: "Circuit inconnu." });

    const previousBestMs = await store.personalBest(db, player.id, track, physics);
    const improved = previousBestMs === null || timeMs < previousBestMs;
    const runId = improved
      ? await store.insertRun(db, {
          playerId: player.id,
          trackId: track,
          timeMs,
          replay: Buffer.from(replay.data, "base64"),
          physics,
        })
      : null;
    const bestMs = improved ? timeMs : previousBestMs!;
    const { rank, players } = await store.rankOf(db, track, physics, bestMs);
    return reply.code(improved ? 201 : 200).send({
      timeMs,
      personalBest: improved,
      previousBestMs,
      bestMs,
      rank,
      players,
      runId,
    });
  });

  // Classement : le meilleur tour de chaque joueur, pour les règles actuelles.
  app.get<{ Params: { slug: string }; Querystring: { limit?: string } }>(
    "/api/tracks/:slug/leaderboard",
    async (request, reply) => {
      const track = trackFor(request.params.slug);
      const id = track ? await store.trackId(db, request.params.slug) : null;
      if (!track || id === null) return reply.code(404).send({ code: "unknown_track", error: "Circuit inconnu." });
      const limit = Math.min(100, Math.max(1, Number.parseInt(request.query.limit ?? "20", 10) || 20));
      const physics = physicsVersion(track);
      return { track: request.params.slug, physics, entries: await store.leaderboard(db, id, physics, limit) };
    },
  );

  // Rejeu d'un tour du classement, pour l'afficher en fantôme.
  app.get<{ Params: { id: string } }>("/api/runs/:id/replay", async (request, reply) => {
    const id = Number.parseInt(request.params.id, 10);
    const stored = Number.isSafeInteger(id) && id > 0 ? await store.replayOf(db, id) : null;
    if (!stored) return reply.code(404).send({ code: "not_found", error: "Tour introuvable." });
    const replay: Replay = {
      version: REPLAY_VERSION,
      track: stored.track,
      physics: stored.physics,
      steps: stored.bytes.length / 3,
      timeMs: stored.timeMs,
      data: stored.bytes.toString("base64"),
    };
    return { username: stored.username, replay };
  });

  return app;
}
