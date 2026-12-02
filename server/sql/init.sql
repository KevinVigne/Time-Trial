-- Exécuté automatiquement au premier démarrage de la base.

CREATE TABLE IF NOT EXISTS players (
  id         SERIAL PRIMARY KEY,
  username   TEXT NOT NULL UNIQUE,
  token      TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tracks (
  id         SERIAL PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS runs (
  id         SERIAL PRIMARY KEY,
  player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  time_ms    INTEGER NOT NULL CHECK (time_ms > 0),
  replay     BYTEA,          -- inputs enregistrés (pas de temps fixe)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_runs_track_time ON runs (track_id, time_ms);

INSERT INTO tracks (slug, name) VALUES ('first-steps', 'First Steps')
ON CONFLICT (slug) DO NOTHING;
