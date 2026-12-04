/**
 * Tests de l'API sur une vraie base PostgreSQL : `npm test -w server`.
 *
 * La base de test est vidée à chaque lancement : par sécurité, son nom doit finir par
 * « _test ». Par défaut : postgres://timetrial:timetrial@localhost:5432/timetrial_test
 * (à créer une fois : `CREATE DATABASE timetrial_test;`), ou TEST_DATABASE_URL.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import type { Replay } from "@time-trial/shared/replay";
import { simulateRun } from "@time-trial/shared/simulate";
import { playLap } from "@time-trial/shared/testing/autopilot";
import { createTestTrack } from "@time-trial/shared/track";
import { buildApp } from "../src/app.ts";
import { createPool, prepareDatabase, type Db } from "../src/db.ts";
import { setAdmin } from "../src/store.ts";
import { MAX_STEPS } from "../src/validation.ts";

const url = process.env.TEST_DATABASE_URL ?? "postgres://timetrial:timetrial@localhost:5432/timetrial_test";
if (!new URL(url).pathname.endsWith("_test")) {
  throw new Error(`Refus de vider ${url} : le nom de la base de test doit finir par « _test ».`);
}

let db: Db;
let app: FastifyInstance;
let fast: Awaited<ReturnType<typeof playLap>>;
let slow: Awaited<ReturnType<typeof playLap>>;

const track = createTestTrack();

async function register(username: string) {
  const res = await app.inject({ method: "POST", url: "/api/players", payload: { username } });
  return { res, body: res.json() as { id: number; username: string; token: string; isAdmin?: boolean; error?: string; code?: string } };
}

function submit(token: string | null, replay: unknown) {
  return app.inject({
    method: "POST",
    url: "/api/runs",
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload: { replay },
  });
}

/** Modifie les commandes d'un tour : braquage à fond pendant une seconde, au milieu. */
function tamper(replay: Replay): Replay {
  const bytes = Buffer.from(replay.data, "base64");
  for (let i = 900; i < 960; i++) bytes[i * 3 + 2] = 254;
  return { ...replay, data: bytes.toString("base64") };
}

before(async () => {
  db = createPool(url);
  await db.query("DROP TABLE IF EXISTS runs, players, tracks CASCADE");
  // Base dans l'état de la première version, pour tester la migration au démarrage.
  await db.query(`
    CREATE TABLE players (id SERIAL PRIMARY KEY, username TEXT NOT NULL UNIQUE,
      token TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE tracks (id SERIAL PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE runs (id SERIAL PRIMARY KEY,
      player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
      time_ms INTEGER NOT NULL CHECK (time_ms > 0), replay BYTEA,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  await prepareDatabase(db);
  await prepareDatabase(db); // deux fois : le schéma doit être idempotent
  app = await buildApp({ db });
  [fast, slow] = await Promise.all([playLap(track), playLap(track, { targetSpeed: 22 })]);
});

after(async () => {
  await app?.close();
  await db?.end();
});

describe("base de données", () => {
  test("une base de la première version est migrée au démarrage", async () => {
    const { rows } = await db.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name IN ('players','runs')",
    );
    const columns = rows.map((r) => r.column_name);
    assert.ok(columns.includes("token_hash"), "players.token renommée en token_hash");
    assert.ok(!columns.includes("token"));
    assert.ok(columns.includes("physics_version"), "runs.physics_version ajoutée");
  });
});

describe("pseudo", () => {
  test("inscription : un jeton est renvoyé, seule son empreinte est stockée", async () => {
    const { res, body } = await register("Kevin");
    assert.equal(res.statusCode, 201);
    assert.equal(body.username, "Kevin");
    assert.ok(body.token.length >= 40);
    const { rows } = await db.query<{ token_hash: string }>("SELECT token_hash FROM players WHERE id = $1", [body.id]);
    assert.notEqual(rows[0].token_hash, body.token);
    assert.match(rows[0].token_hash, /^[0-9a-f]{64}$/);
  });

  test("pseudo déjà pris, sans tenir compte de la casse", async () => {
    const { res, body } = await register("KEVIN");
    assert.equal(res.statusCode, 409);
    assert.equal(body.code, "username_taken");
  });

  for (const bad of ["ab", "un pseudo beaucoup trop long", "pas d'espace", "", 42]) {
    test(`pseudo invalide refusé : ${JSON.stringify(bad)}`, async () => {
      const res = await app.inject({ method: "POST", url: "/api/players", payload: { username: bad } });
      assert.equal(res.statusCode, 400);
    });
  }

  test("/api/me reconnaît le jeton, et refuse un jeton inconnu", async () => {
    const { body } = await register("Moi_123");
    const ok = await app.inject({ url: "/api/me", headers: { authorization: `Bearer ${body.token}` } });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json().username, "Moi_123");
    const ko = await app.inject({ url: "/api/me", headers: { authorization: `Bearer ${"x".repeat(43)}` } });
    assert.equal(ko.statusCode, 401);
  });

  test("administrateur : jamais à l'inscription, donné en ligne de commande", async () => {
    const { body } = await register("Chef_Admin");
    assert.equal(body.isAdmin, false);
    const me = () => app.inject({ url: "/api/me", headers: { authorization: `Bearer ${body.token}` } });
    assert.equal((await me()).json().isAdmin, false);
    assert.equal((await setAdmin(db, "chef_admin", true))?.isAdmin, true); // casse ignorée
    assert.equal((await me()).json().isAdmin, true);
    await setAdmin(db, "Chef_Admin", false);
    assert.equal((await me()).json().isAdmin, false);
    assert.equal(await setAdmin(db, "Inconnu_404", true), null);
  });
});

describe("envoi des tours", () => {
  let token: string;
  before(async () => {
    token = (await register("Pilote")).body.token;
  });

  test("sans pseudo : refusé", async () => {
    assert.equal((await submit(null, fast.replay)).statusCode, 401);
  });

  test("premier tour valide : rejoué, classé 1er", async () => {
    const res = await submit(token, fast.replay);
    assert.equal(res.statusCode, 201, res.body);
    const body = res.json();
    assert.equal(body.timeMs, Math.floor(fast.state.lastRunMs!));
    assert.equal(body.personalBest, true);
    assert.equal(body.previousBestMs, null);
    assert.equal(body.rank, 1);
  });

  test("le même tour renvoyé n'est pas un nouveau record", async () => {
    const res = await submit(token, fast.replay);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().personalBest, false);
    const { rows } = await db.query("SELECT count(*)::int AS n FROM runs");
    assert.equal(rows[0].n, 1, "un seul tour stocké");
  });

  test("commandes modifiées : le serveur ne reproduit pas le tour", async () => {
    const res = await submit(token, tamper(fast.replay));
    assert.equal(res.statusCode, 422);
    assert.ok(["not_reproducible", "time_mismatch"].includes(res.json().code));
  });

  test("temps annoncé plus rapide que le tour réel : refusé", async () => {
    const res = await submit(token, { ...fast.replay, timeMs: fast.replay.timeMs - 2000 });
    assert.equal(res.statusCode, 422);
    assert.equal(res.json().code, "time_mismatch");
  });

  test("règles de simulation différentes : refusé avec un message clair", async () => {
    const res = await submit(token, { ...fast.replay, physics: "0-00000000" });
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().code, "physics_mismatch");
  });

  test("circuit inconnu", async () => {
    assert.equal((await submit(token, { ...fast.replay, track: "inconnu" })).statusCode, 404);
  });

  test("enregistrement illisible ou trop long", async () => {
    assert.equal((await submit(token, { nimporte: "quoi" })).statusCode, 400);
    const steps = MAX_STEPS + 1;
    const huge = { ...fast.replay, steps, data: Buffer.alloc(steps * 3).toString("base64") };
    const res = await submit(token, huge);
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().code, "too_long");
  });
});

describe("classement", () => {
  test("le meilleur tour de chaque joueur, du plus rapide au plus lent", async () => {
    const lent = (await register("Escargot")).body.token;
    const res = await submit(lent, slow.replay);
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().rank, 2);
    assert.equal(res.json().players, 2);

    const board = await app.inject({ url: "/api/tracks/first-steps/leaderboard" });
    assert.equal(board.statusCode, 200);
    const entries = board.json().entries as { rank: number; username: string; timeMs: number }[];
    assert.deepEqual(
      entries.map((e) => [e.rank, e.username]),
      [
        [1, "Pilote"],
        [2, "Escargot"],
      ],
    );
    assert.ok(entries[0].timeMs < entries[1].timeMs);
  });

  test("un tour du classement se rejoue à l'identique (fantôme)", async () => {
    const board = await app.inject({ url: "/api/tracks/first-steps/leaderboard" });
    const first = board.json().entries[0];
    const res = await app.inject({ url: `/api/runs/${first.runId}/replay` });
    assert.equal(res.statusCode, 200);
    const { username, replay } = res.json();
    assert.equal(username, "Pilote");
    const sim = await simulateRun(track, replay);
    assert.ok(sim.finished);
    assert.equal(Math.floor(sim.timeMs!), first.timeMs);
  });

  test("circuit inconnu et tour introuvable", async () => {
    assert.equal((await app.inject({ url: "/api/tracks/nope/leaderboard" })).statusCode, 404);
    assert.equal((await app.inject({ url: "/api/runs/999999/replay" })).statusCode, 404);
    assert.equal((await app.inject({ url: "/api/runs/abc/replay" })).statusCode, 404);
  });
});
