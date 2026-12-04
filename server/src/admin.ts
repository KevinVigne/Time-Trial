/**
 * Donne (ou retire) le rôle d'administrateur à un joueur déjà inscrit.
 *
 *   npm run admin -w server -- <pseudo>            donne le rôle
 *   npm run admin -w server -- <pseudo> --retirer  le retire
 *
 * Dans Docker : docker compose exec server npm run admin -w server -- <pseudo>
 * L'administrateur peut ouvrir les réglages de conduite dans le jeu.
 */
import { createPool, prepareDatabase } from "./db.ts";
import { setAdmin } from "./store.ts";

const [username, flag] = process.argv.slice(2);
if (!username || (flag !== undefined && flag !== "--retirer")) {
  console.error("Usage : npm run admin -w server -- <pseudo> [--retirer]");
  process.exit(1);
}

const db = createPool(process.env.DATABASE_URL ?? "postgres://timetrial:timetrial@localhost:5432/timetrial");
try {
  await prepareDatabase(db); // ajoute la colonne is_admin si la base est ancienne
  const player = await setAdmin(db, username, flag !== "--retirer");
  if (!player) {
    console.error(`Aucun joueur « ${username} » : choisis d'abord ce pseudo dans le jeu (touche P).`);
    process.exitCode = 1;
  } else {
    console.log(`${player.username} ${player.isAdmin ? "est maintenant administrateur" : "n'est plus administrateur"}.`);
    console.log("Recharge la page du jeu pour que ça prenne effet.");
  }
} finally {
  await db.end();
}
