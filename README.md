# Time Trial

Jeu de course 3D en time trial, multijoueur asynchrone (fantômes + classement).

**Stack :** Three.js + Rapier (client, TypeScript, Vite) · Node.js + Fastify (API) · PostgreSQL · Docker

## Démarrage

```bash
docker compose up --build
```

- Jeu : http://localhost:5173
- API : http://localhost:3000/health et http://localhost:3000/api/tracks
- Base : `localhost:5432` (identifiants dans `.env`)

Au premier lancement, `server/sql/init.sql` crée les tables (`players`, `tracks`, `runs`) et un circuit de départ.
Pour repartir d'une base vide : `docker compose down -v`.

## Sans Docker

```bash
# Base de données : lance seulement le service db
docker compose up db

# API
cd server && npm install && npm run dev

# Client
cd client && npm install && npm run dev
```

## Contrôles

| Action | Touches |
| --- | --- |
| Accélérer | ↑ / Z / W |
| Freiner | ↓ / S / Espace |
| Tourner | ← → / Q D / A D |
| Retry | R |
| Panneau de réglages | T |

## Régler la conduite

Appuie sur **T** en jeu : chaque paramètre (moteur, direction, suspension, drift, boost) est un slider qui agit immédiatement. Les valeurs modifiées sont surlignées et sauvegardées dans le navigateur. « Copier les valeurs » exporte un JSON des changements, à reporter dans `client/src/game/tuning.ts` pour les figer comme nouveaux défauts.

Test de conduite sans navigateur (accélération, freinage, virage, drift, stabilité) :

```bash
cd client && npm run test:physics
```

## Structure

```
client/src/game/physics.ts   Physique Rapier à pas fixe (60 Hz), sans dépendance au rendu
client/src/game/tuning.ts    Paramètres de conduite réglables (valeurs par défaut, bornes)
client/src/game/tuning-panel.ts  Panneau de réglages en direct (touche T)
client/src/game/input.ts     Lecture du clavier
client/scripts/drive-test.mts  Test de conduite sans navigateur
client/src/game/car-view.ts  Voiture 3D pilotée par la physique
client/src/main.ts           Scène Three.js, caméra, boucle de jeu
server/src/index.ts          API Fastify (/health, /api/tracks)
server/sql/init.sql          Schéma de la base
```

## Prochaines étapes

2. Régler le ressenti de conduite : réactivité, suspension, drift, manette
3. Circuit, checkpoints et chrono
4. Enregistrement des inputs et fantôme
5. Routes API pour envoyer un temps et lire le classement
