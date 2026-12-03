import { readFile } from "node:fs/promises";
import pg from "pg";
import { TRACKS } from "@time-trial/shared/tracks";

export type Db = pg.Pool;

export function createPool(connectionString: string): Db {
  return new pg.Pool({ connectionString });
}

/**
 * Applique le schéma (idempotent) et déclare les circuits connus du code partagé.
 * Appelé à chaque démarrage : une base d'une version précédente est mise à jour.
 */
export async function prepareDatabase(db: Db) {
  const schema = await readFile(new URL("../sql/init.sql", import.meta.url), "utf8");
  await db.query(schema);
  for (const info of Object.values(TRACKS)) {
    await db.query(
      "INSERT INTO tracks (slug, name) VALUES ($1, $2) ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name",
      [info.slug, info.name],
    );
  }
}
