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

## Chronométrage

Format : **un tour, départ arrêté**. La voiture démarre sur la ligne, le chrono part à la première commande, et le tour est validé au retour sur la ligne d'arrivée — à condition d'avoir franchi les 3 checkpoints dans l'ordre (les arches bleues, qui verdissent au passage). Le meilleur temps est gardé dans le navigateur ; **R** relance une tentative.

`client/src/game/timing.ts` est pur comme la physique et avance par pas fixes de 1/60 s : il pourra rejouer un enregistrement d'inputs et retrouver exactement le même temps, côté client comme côté serveur pour valider un record. Le franchissement est interpolé **à l'intérieur** du pas, donc le temps ne dépend pas de la vitesse de la machine.

## Modèle 3D de la voiture

La voiture est le modèle **Low Poly F1** de *SainDeveloper*, récupéré sur [Fab](https://www.fab.com/listings/9f5e580d-e530-470e-8a16-f69dca2c19c6) (gratuit), converti du FBX vers glTF puis optimisé pour le web (textures WebP) : `client/public/models/lowpolyf1.glb`, 537 ko.

`client/src/game/car-model.ts` contient les mesures relevées dans le fichier (centre et rayon de chaque roue, boîte de la coque). La physique **et** le rendu en dérivent, donc les roues affichées tombent exactement sur les roues simulées. Pour changer de modèle, il suffit de refaire ces mesures.

Si le fichier est absent, le jeu reste jouable : des formes simples (caisse et cylindres) le remplacent.

## Régler la conduite

Appuie sur **T** en jeu : chaque paramètre (moteur, direction, suspension, drift, boost) est un slider qui agit immédiatement. Les valeurs modifiées sont surlignées et sauvegardées dans le navigateur. « Copier les valeurs » exporte un JSON des changements, à reporter dans `client/src/game/tuning.ts` pour les figer comme nouveaux défauts.

Test de conduite sans navigateur (accélération, freinage, virage, drift, stabilité) :

```bash
cd client && npm run test:physics
```

## Structure

```
client/src/game/physics.ts   Physique Rapier à pas fixe (60 Hz), sans dépendance au rendu
client/src/game/timing.ts    Chrono : portes, checkpoints, splits (pur, rejouable)
client/src/game/tuning.ts    Paramètres de conduite réglables (valeurs par défaut, bornes)
client/src/game/tuning-panel.ts  Panneau de réglages en direct (touche T)
client/src/game/input.ts     Lecture du clavier
client/scripts/drive-test.mts  Test de conduite sans navigateur
client/src/game/car-model.ts Mesures du modèle 3D : géométrie partagée physique / rendu
client/src/game/car-view.ts  Voiture 3D pilotée par la physique (modèle glTF, formes simples en secours)
client/public/models/        Modèle 3D de la voiture
client/src/main.ts           Scène Three.js, caméra, boucle de jeu
server/src/index.ts          API Fastify (/health, /api/tracks)
server/sql/init.sql          Schéma de la base
```

## Prochaines étapes

- Régler le ressenti de conduite : réactivité, suspension, drift, manette
- Enregistrement des inputs et voiture fantôme (son record, le record du circuit, un joueur du classement)
- Identification par pseudo, envoi des temps et classement par circuit
- Validation des temps côté serveur en rejouant les inputs
