-- Schéma de la base.
--
-- Idempotent : Docker l'exécute à la création de la base, et le serveur le réapplique à
-- chaque démarrage. Une base créée par une version précédente est ainsi mise à jour
-- sans manipulation.

CREATE TABLE IF NOT EXISTS players (
  id         SERIAL PRIMARY KEY,
  username   TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,   -- SHA-256 du jeton : le jeton lui-même n'est jamais stocké
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration : la première version stockait le jeton en clair dans une colonne « token ».
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'players' AND column_name = 'token'
  ) THEN
    ALTER TABLE players RENAME COLUMN token TO token_hash;
  END IF;
END $$;

-- Administrateur : seul rôle qui peut modifier les réglages de conduite dans le jeu.
-- Donné en ligne de commande (npm run admin -w server -- <pseudo>), jamais par l'API.
ALTER TABLE players ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false;

-- Un pseudo est unique sans tenir compte de la casse : « Kevin » et « kevin » sont le même.
CREATE UNIQUE INDEX IF NOT EXISTS players_username_lower ON players (lower(username));

CREATE TABLE IF NOT EXISTS tracks (
  id         SERIAL PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Un tour validé par le serveur. On ne garde que les améliorations d'un joueur :
-- chaque ligne bat la précédente du même joueur sur le même circuit.
CREATE TABLE IF NOT EXISTS runs (
  id         SERIAL PRIMARY KEY,
  player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  time_ms    INTEGER NOT NULL CHECK (time_ms > 0),
  replay     BYTEA,          -- commandes du tour, 3 octets par pas (voir shared/src/replay.ts)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Empreinte des règles de simulation (shared/src/version.ts) : quand les règles changent,
-- les anciens tours ne sont plus rejouables et sortent du classement.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS physics_version TEXT NOT NULL DEFAULT 'ancienne';

CREATE INDEX IF NOT EXISTS idx_runs_leaderboard ON runs (track_id, physics_version, player_id, time_ms);

-- Les circuits sont aussi déclarés par le serveur au démarrage (shared/src/tracks.ts).
INSERT INTO tracks (slug, name) VALUES ('first-steps', 'First Steps')
ON CONFLICT (slug) DO NOTHING;
