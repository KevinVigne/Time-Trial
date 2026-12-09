# Time Trial

Jeu de course 3D en time trial, multijoueur asynchrone : chacun roule seul, le serveur **rejoue** chaque tour pour le valider, puis le classe.

**Stack :** Three.js + Rapier (client, TypeScript, Vite) · Node.js + Fastify (API) · PostgreSQL · Docker · monorepo à workspaces npm

## Démarrage

```bash
copy .env.example .env        # Windows (ou cp sous macOS / Linux) — une seule fois
docker compose up --build -V
```

- Jeu : http://localhost:5173
- API : http://localhost:3000/health

`-V` recrée les volumes de dépendances des conteneurs. Il est **indispensable la première fois après cette version** (le projet est passé en monorepo), et plus généralement après tout changement de `package.json`. Sans lui, Docker réutilise les anciennes dépendances et le client ne trouve pas `@time-trial/shared`.

La base existante est conservée et mise à jour automatiquement au démarrage du serveur. Pour repartir d'une base vide : `docker compose down -v`.

## Sans Docker

Node 20 ou plus. Les dépendances s'installent **à la racine** (workspaces) :

```bash
npm install
docker compose up db           # ou un PostgreSQL local
npm run dev:server             # API sur :3000
npm run dev:client             # jeu sur :5173
```

Le client seul suffit pour conduire : sans serveur, les temps restent locaux.

## Contrôles

| Action | Touches par défaut |
| --- | --- |
| Accélérer | ↑ / Z (W en QWERTY) |
| Freiner, reculer | ↓ / S / Espace |
| Tourner | ← → / Q D (A D en QWERTY) |
| Repartir du dernier checkpoint | Retour arrière / Entrée |
| Recommencer | R |
| Changer de caméra | C |
| Choisir le fantôme (sur la ligne) | 0 à 9, ou clic |
| Fantôme (afficher/masquer) | G |
| Choisir un pseudo | P |
| Réglages de conduite (admin) | T |
| Menu d'options (pause) | Échap, ou l'engrenage en bas à droite |
| Drifter (au-dessus de ~185 km/h) | braquer, puis taper le frein ; braquer pour se mettre plus en travers, contre-braquer pour redresser |

Toutes les touches se changent dans **Options → Touches** (trois touches par action, mémorisées dans le navigateur). Échap et 0 à 9 sont réservés.

## Menu d'accueil et cartes

À l'arrivée sur le site, un **menu d'accueil** : le choix des cartes au centre (plan vu du ciel coloré par l'altitude, longueur, dénivelé, ton record et le record en ligne), le style du véhicule à droite (la voiture tourne au-dessus), l'engrenage des options en bas à droite. Le jeu est en pause tant que le menu est ouvert ; on y revient par Options → **Menu principal**. Le dernier circuit joué est mémorisé ; `?piste=col-des-lacets` dans l'adresse ouvre directement un circuit.

| Carte | Longueur | Relief | Particularités |
| --- | --- | --- | --- |
| First Steps | 1,67 km | plat | longues lignes droites, chicane, épingle à drifter |
| Col des Lacets | 1,75 km | 29 m de dénivelé | épingles relevées à 16° en montée, tremplin (≈ 2 s de vol), spirale relevée de 450° qui passe sous elle-même, 4 checkpoints |

Sous les cartes, le **classement en ligne** : le top 10 de chaque carte (onglet par carte), avec l'écart au premier et ta ligne surlignée. Il est relu à chaque retour au menu.

**Virages lisses et bordures** : les virages sont découpés au plus tous les 1,5° (et 1 m), la route et les bordures ont des normales lissées, et le dévers monte progressivement. Les anciens murs (pavés alignés, en dents de scie dans les courbes) sont remplacés par des **bordures continues façon Trackmania** : rouge et crème dans les virages, béton en ligne droite. Côté physique, la bordure est un mur vertical continu de 2,2 m (maillage lissé, sans frottement) : la voiture **glisse le long** et se réaligne au lieu d'accrocher ou de rebondir. Les rayons de suspension ignorent les bordures, pour ne pas « monter » dessus.

**Murs façon Trackmania** : les bordures sont toujours solides (on ne passe jamais par-dessus) et répondent comme dans Trackmania :
- la vitesse le long du mur est gardée entière : on glisse sans perte, et on peut s'appuyer sur le mur pour tourner (« wallbang ») ;
- la vitesse vers le mur rebondit vers la piste, d'autant moins que le choc est de face : de biais à 30°, on garde ~87 % de sa vitesse, à 45° ~71 %, de face la voiture s'arrête presque net ;
- un choc franc fait pivoter la voiture (nez vers la piste, selon sa violence) et la laisse glisser un quart de seconde ; aucun redressement automatique sinon.

Les murs sont calculés à la main (`wallContact` dans `shared/src/physics.ts`) plutôt que par Rapier : contre un mur fait de triangles, Rapier accrochait les jonctions et figeait parfois la voiture plusieurs pas de suite (on n'avançait plus qu'à moitié de sa vitesse en longeant un mur). À chaque pas, les coins de la voiture sont situés par rapport au bord de la route (jusqu'à 2,2 m de haut) ; un coin qui dépasse replace la voiture, et la réponse ci-dessus s'applique. Réglages admin : rebond, pivot, durée de glisse. Sans bordure, la voiture ne quitte la piste qu'en s'envolant d'un tremplin.

**Décor solide** : le relief autour de la piste (`shared/src/relief.ts`) est partagé entre l'affichage et la physique, qui en fait un sol Rapier (heightfield) sur la même grille de 9 m : si la voiture quitte la piste (envol d'un tremplin), elle roule dans l'herbe et bute sur les collines. Le relief est calculé une fois par circuit (~70 ms) et gardé en cache. Les arbres et les rochers sont solides aussi : leur placement (tirage pseudo-aléatoire à graine) est dans le même fichier, et la physique en fait deux maillages (tous les arbres, tous les rochers). Un arbre est solide sous toute sa ramure (cylindre de ~1,3 m de rayon), pas seulement à son tronc : sinon la voiture passait sous le feuillage et semblait traverser l'arbre plutôt qu'un millier d'objets séparés.

**Herbe** : hors piste, beaucoup moins d'adhérence (12 % de la route : on glisse de 30° à 50° en braquant), moins d'accélération (60 %) et un léger frottement, au prorata des roues dans l'herbe, comme dans Trackmania.

**Effets et son** (`client/src/game/effects.ts`, `car-audio.ts`, purement décoratifs) : étincelles quand on frotte une bordure, poussière derrière les roues dans l'herbe, lignes de vitesse sur les bords de l'écran au-delà de ~170 km/h (plus marquées en boost). Côté son : moteur de **F1 actuelle, V6 1,6 L turbo hybride** (`client/src/game/f1-engine.ts`), entièrement synthétisé : note d'allumage d'un V6 (3 explosions par tour, de 200 Hz au ralenti à ~600 Hz à 12 500 tr/min) riche en harmoniques, grain de combustion (bruit battant au rythme des explosions), résonance d'échappement, sifflement du turbo qui suit la pression (avec son temps de réponse), souffle de la soupape de décharge au lever de pied, gémissement du MGU-K, pétarades en décélération, passages de rapports quasi instantanés (boîte « seamless »). Aussi : crissement métallique contre les bordures, grondement dans l'herbe, souffle au déclenchement d'un boost, choc à la réception d'un saut. Frôler une bordure ne coûte presque rien : frottement de 2 m/s², et la vitesse prise par un frôlement est rendue (un choc franc, lui, coûte).

**Garder la vitesse en relief** : comme dans Trackmania, une montée ralentit à peine (la part de gravité qui freine est compensée à 80 %), et les changements de pente ou de dévers ne coûtent plus de vitesse : d'un pas à l'autre, la vitesse dans le plan de la route prise par le choc contre le revêtement est rendue (gravité comprise). À la réception d'un saut, seule la part verticale est perdue. En l'air, roulis et tangage s'amortissent vite : décoller en braquant ne fait plus partir en tonneau. Sur le Col des Lacets, le pilote automatique passe de 53,5 s à 36,9 s.

**Suspension qui ne talonne plus** : Rapier plafonne par défaut la force de chaque suspension à 6 000 N, soit 24 m/s² pour une voiture d'une tonne, moins que gravité + appui + virage relevé. Dans les virages relevés, la suspension était en butée 92 % du temps (roues enfoncées dans la route) et la coque raclait le revêtement 68 % du temps : c'était le ralentissement ressenti. Le plafond est relevé à 50 000 N par roue : plus aucun frottement de coque. Tous ces seuils se règlent dans le panneau admin (T).

**Relief dans le moteur** : chaque segment de circuit peut monter ou descendre (`rise`, pente adoucie ou cassure nette avec `linear`) et les virages être relevés (`bank`). Les bordures suivent la pente et le dévers ; la route en relief a sa propre surface physique (le sol plat est descendu à −3 m) ; les portes ne comptent qu'à hauteur de route (passer sous un pont ne valide pas le checkpoint du dessus). La conduite se calcule dans le plan de la route, et la voiture reste collée au revêtement (alignement sur la normale de la route, appui aérodynamique, remise à plat en l'air).

## Raccourcis

First Steps a deux raccourcis, chacun entre deux checkpoints (on ne peut pas sauter de checkpoint) :

- **Allée de la chicane** (visible) : une allée droite et étroite (8 m) qui file tout droit à travers la chicane de la première moitié, quand la piste part en S. Environ 1,2 s de gagné, à condition de viser juste l'entrée.
- **Voie cachée** (secrète) : une voie de terre de 6 m, sans marquage, derrière le mur extérieur de la ligne droite du slalom (seconde moitié). On y entre par une ouverture dans le mur juste après le passage de mi-parcours, on file sur trois boosts et on ressort plus loin. Environ 0,3 s de gagné.

Côté code, un raccourci est un **embranchement** (`Branch` dans `shared/src/track.ts`) : une courbe lisse (Hermite) entre deux points de la piste, avec sa largeur, son revêtement et ses boosts. Les murs sont le bord de l'ensemble des routes : la piste et ses embranchements. Là où deux routes se recouvrent, les bordures s'interrompent (`borderRuns`), et la physique (`wallContact`) ne bloque un coin de la voiture que s'il sort de toutes les routes. Le décor reste plat et dégagé autour des raccourcis. Les tests font le tour par chaque raccourci : tour valide, plus rapide, rejeu exact.

## Respawn et caméras

**Respawn** (Retour arrière ou Entrée) : comme dans Trackmania 2020, la voiture repart du dernier checkpoint franchi, avec la vitesse qu'elle avait en le passant (avant le premier checkpoint : retour au départ, arrêté). Le chrono continue. Le respawn est enregistré dans le rejeu (la valeur 255 de l'octet de direction, libre jusqu'ici : le format reste à 3 octets par pas), donc le serveur et les fantômes le rejouent à l'identique.

**Caméras** (C, ou Options → Jeu → Affichage) : Poursuite, Proche, Lointaine et Capot. Le choix est mémorisé dans le navigateur. En vue capot, la vitesse sur l'aileron est masquée.

## Voiture et skin

Options (Échap) → onglet **Voiture** : choix du modèle, six livrées toutes prêtes (noms inventés), couleur de chaque zone (carrosserie, aileron arrière, nez et aileron avant, jantes) et finition (satiné, brillant, mat, métallisé). Tout s'applique en direct et reste mémorisé dans le navigateur. **Purement visuel** : la physique, la hitbox et le classement sont les mêmes pour tous les modèles (chaque modèle est recalé sur les roues simulées). Les fantômes gardent leur blanc givré.

| Modèle | Fichier | Origine |
| --- | --- | --- |
| F1 low poly | `client/public/models/lowpolyf1.glb` | « Low Poly F1 », SainDeveloper (Fab) |
| F1 2022 | `client/public/models/f1-2022.glb` | STL fourni par le joueur, converti par `npm run import:f1-2022 -w client -- <fichier.stl>` |

Le script de conversion découpe le STL (une seule pièce, sans couleurs) en zones de peinture et en roues, recale les roues sur celles de la physique et retire les détails invisibles (boutons du volant) : environ 32 000 triangles au lieu de 49 000.

> ⚠️ Licences : le dépôt est public, donc ces fichiers 3D y sont téléchargeables. Vérifier que la licence de chaque modèle autorise cette redistribution (CC0 ou CC-BY : oui ; licences « Royalty Free » des boutiques : souvent non).

## Pendant la course

- **Écran dégagé** : record, fantôme, pseudo et rappel des touches ne s'affichent qu'avant le départ et après l'arrivée. Restent le chrono, le compteur de checkpoints (« CP 1/3 ») et la vitesse.
- **Vitesse sur la voiture**, au-dessus de l'aileron arrière, en plus du compteur en bas.
- **Écart à chaque checkpoint** (et à l'arrivée) :
  - **doré** : plus rapide que ton record perso ;
  - **bleu** : plus lent que ton record, mais plus rapide que ton dernier tour terminé ;
  - **rouge** : en retard (écart au record).

## Administrateur

Les **réglages de conduite** (touche T) et l'affichage de la **hitbox** sont réservés à l'administrateur. Pour les autres joueurs, la voiture roule toujours avec les réglages par défaut. Le rôle est stocké en base (`players.is_admin`) et ne se donne qu'en ligne de commande, jamais par l'API :

```bash
# le joueur doit d'abord avoir choisi ce pseudo dans le jeu
docker compose exec server npm run admin -w server -- MonPseudo            # donner le rôle
docker compose exec server npm run admin -w server -- MonPseudo --retirer  # le retirer
```

Recharger ensuite la page du jeu.

## Hitbox

La carrosserie n'est plus un pavé unique de 4,8 × 2 m : six pavés suivent la F1 (pontons, prise d'air, monocoque, nez, ailerons avant et arrière), et chaque roue a son cylindre, qui touche les murs et obstacles mais pas le sol (le contact au sol reste celui des rayons de suspension). Masse et inertie sont fixées à part, et le centre de gravité est à 32 cm du sol, comme sur une F1 : un choc de roue contre un mur ne retourne pas la voiture.

## Son et traces de pneus

**Son** (`client/src/game/car-audio.ts`) : entièrement synthétisé avec Web Audio, aucun fichier audio. Moteur à trois oscillateurs saturés dont le régime suit les rapports, crissement des pneus en drift et au freinage, vent qui monte avec la vitesse, choc contre les murs. Il est actif par défaut (les navigateurs attendent tout de même un premier clic ou une première touche) ; le menu d'options (Échap) le coupe et règle le volume.

**Traces de pneus** (`client/src/game/skid-marks.ts`) : les roues arrière marquent l'asphalte en drift et en dérapage, les quatre au freinage appuyé. Une seule géométrie en anneau (3 000 segments, un appel de dessin) ; les plus anciennes sont réécrites, tout s'efface au retry. Purement visuel : la physique et le classement ne changent pas.

## Conduite façon Trackmania 2020

La voiture imite la Stadium Car de Trackmania 2020. Nadeo n'a jamais publié sa physique : le modèle reproduit le **comportement mesuré par la communauté**, pas le code du jeu.

| Repère | Trackmania 2020 (communauté) | Ici (`npm run measure -w shared`) |
| --- | --- | --- |
| Rapports | 102 / 162 / 235 / 342 km/h | identiques, avec une courte coupure à chaque passage |
| Glisse à fond de braquage sur route | pas avant ~600 km/h | idem (adhérence latérale de 120 m/s²) |
| Drift | frein + braquage au-dessus de ~180-190 km/h, sans perte de vitesse, angle libre | au-dessus de 185 km/h, virage 1,3× plus serré, aucun angle maximal (le braquage fait pivoter, le contre-braquage redresse), freinage qui grandit avec l'angle |
| Braquage au clavier | immédiat | immédiat, rayon qui grandit avec la vitesse |
| 0 → 100 / 0 → 200 km/h | non publié | ~1,6 s / ~4,7 s (estimation) |
| Gravité | non publiée, plus forte que la réalité | 15 m/s² (estimation, réglable) |

Le modèle est « arcade » : vitesse et lacet sont pilotés directement (`shared/src/physics.ts`), Rapier ne gère que la suspension, la gravité et les chocs. La détection continue des collisions (CCD) empêche de traverser les murs à haute vitesse.

Le circuit de test fait **1,7 km** (lignes droites de 300 m, courbe rapide, chicane, épingle à drifter) pour qu'on puisse y dépasser 280 km/h.

## Organisation du dépôt

```
shared/   Code du jeu commun au client et au serveur (aucune dépendance au navigateur)
  src/physics.ts      Physique Rapier à pas fixe (60 Hz), reproductible au bit près
  src/track.ts        Circuit : tracé, bordures, obstacles, boosts, checkpoints
  src/timing.ts       Chrono : portes, checkpoints, splits
  src/replay.ts       Enregistrement des commandes (3 octets par pas)
  src/simulate.ts     Déroulement d'un tour pas à pas — LA fonction partagée client/serveur
  src/version.ts      Empreinte des règles de simulation
  src/tracks.ts       Circuits connus
  src/tuning.ts       Paramètres de conduite (valeurs par défaut, bornes)
  src/car-model.ts    Mesures du modèle 3D : géométrie partagée physique / rendu
  src/testing/        Pilote automatique pour les tests
  scripts/drive-test.mts   Tests du code de jeu
  scripts/measure.mts      Mesures de conduite (accélération, freinage, virage, drift)
client/   Jeu (Three.js)
  src/main.ts         Boucle de jeu, caméra, branchement du HUD
  src/game/art.ts     Direction artistique : palette et lumière, source unique
  src/game/           Mise en scène (stage, sky, ground), voiture, circuit, fantôme, clavier, réglages
  src/online/         Appels à l'API, choix du pseudo
  src/ui/             Thème de l'interface et HUD
  public/models/      Modèle 3D de la voiture
server/   API (Fastify + PostgreSQL)
  src/app.ts          Routes
  src/validation.ts   Validation d'un tour par rejeu
  src/store.ts        Requêtes SQL
  sql/init.sql        Schéma (idempotent, appliqué à chaque démarrage)
  test/api.test.ts    Tests de l'API sur une vraie base
```

## Classement en ligne et anti-triche

Au premier lancement, le jeu propose un **pseudo** (3 à 16 caractères). Le serveur renvoie un jeton gardé par le navigateur ; la base n'en stocke que l'empreinte SHA-256. On peut jouer sans pseudo (Échap) et en choisir un plus tard avec **P**.

À chaque tour bouclé, le client envoie l'enregistrement de ses commandes. Le serveur **ne croit pas le temps annoncé** : il rejoue les commandes dans le même moteur, avec le même code (`shared/src/simulate.ts`), et recalcule le temps. Il refuse le tour si :

- les commandes ont été modifiées, ou le tour ne se reproduit pas (raccourci, checkpoint manqué…) ;
- le temps annoncé diffère du temps recalculé ;
- le jeu utilise d'autres règles de simulation que le serveur (version différente).

Le classement garde le meilleur tour de chaque joueur. Une validation prend environ 200 ms.

Limite connue, commune aux jeux qui valident par rejeu : un tour dont les commandes sont calculées par un programme reste un vrai tour dans le moteur, et passe.

### Pourquoi le rejeu est exact

Rejouer les mêmes commandes doit redonner **exactement** le même tour, au bit près. Trois règles le garantissent :

1. **Pas fixe** de 1/60 s, et franchissement des portes interpolé à l'intérieur du pas.
2. **Un monde neuf à chaque tour.** `physics.reset()` reconstruit tout le monde physique : Rapier garde des caches internes (impulsions de contact, état des roues) qu'un simple repositionnement ne vide pas. Le monde neuf est posé pendant un nombre fixe de pas, puis **figé jusqu'à la première commande** : attendre 2 s ou 2 min sur la ligne mène au même état. Sans cela, une tentative ratée suivie d'un retry et d'une attente suffisait à rendre un tour non reproductible.
3. **Commandes quantifiées avant la physique.** Elles sont stockées sur un octet ; `quantizeInput()` s'applique *avant* de les donner à la physique, sinon le joueur roule avec la valeur exacte et le rejeu avec la valeur arrondie. En boucle ouverte, cet écart minuscule s'amplifie jusqu'à envoyer la voiture dans le mur.

### Empreinte des règles

`shared/src/version.ts` calcule une empreinte des réglages par défaut, de la géométrie de la voiture et du tracé. Dès qu'on modifie l'un d'eux, l'empreinte change : les anciens tours, qui ne sont plus rejouables, sortent du classement, et un client resté sur l'ancienne version est prévenu qu'il doit recharger la page. Le code ne se mesure pas : **après une modification de logique dans `physics.ts`, `timing.ts` ou `replay.ts`, il faut incrémenter `RULES_VERSION`**.

Les tours faits avec le panneau de réglages ouvert et des valeurs modifiées sont **hors classement** : ils ne seraient pas reproductibles avec les règles officielles.

### API

| Méthode | Route | Rôle |
| --- | --- | --- |
| `POST` | `/api/players` | Créer un pseudo → `{ id, username, token }` |
| `GET` | `/api/me` | Vérifier son jeton |
| `POST` | `/api/runs` | Envoyer un tour `{ replay }` → temps validé, rang, record perso |
| `GET` | `/api/tracks` | Circuits et empreinte de leurs règles |
| `GET` | `/api/tracks/:slug/leaderboard` | Meilleur tour de chaque joueur |
| `GET` | `/api/runs/:id/replay` | Rejeu d'un tour, pour l'afficher en fantôme |

Les routes authentifiées attendent `Authorization: Bearer <jeton>`.

## Chronométrage

Un tour, **départ arrêté** : la voiture attend sur la ligne, le chrono part à la première commande, et le tour est validé au retour sur la ligne — à condition d'avoir franchi les 3 checkpoints dans l'ordre (les arches bleues, qui verdissent au passage).

## Fantôme

Tant que la voiture attend sur la ligne, un menu en bas à gauche propose le fantôme à affronter :

| Touche | Fantôme |
| --- | --- |
| 0 | Aucun |
| 1 | Ton record, gardé sur cet appareil |
| 2 | Le record du circuit |
| 3 à 9 | Les joueurs suivants du classement |

Le choix est mémorisé. Tant que tu n'as rien choisi, le jeu prend ton record s'il existe, sinon le record du circuit : un nouveau joueur a tout de suite quelqu'un à suivre. Un joueur du classement est suivi par son **pseudo** : quand il s'améliore, son fantôme suit son nouveau meilleur tour. Le classement est rafraîchi au plus toutes les 15 s, à chaque retry, et après chaque tour envoyé. Un changement demandé en plein tour attend le départ suivant.

La F1 fantôme est bleue et translucide, avec le nom du pilote au-dessus. Elle roule dans son **propre monde physique** : les deux voitures ne se gênent pas, et les obstacles renversés par l'une ne dévient pas l'autre. Si elle arrive après le départ (modèle en chargement, rejeu en téléchargement), elle rattrape d'un coup les pas déjà joués et reste synchronisée.

À chaque checkpoint, le HUD affiche ton écart **avec le fantôme en piste** (ou avec ton record s'il n'y en a pas). Le serveur ne stocke pas les temps de passage d'un tour : le jeu les retrouve en rejouant une fois le tour, sans affichage, au moment de le choisir (~0,2 s).

## Direction artistique « Heure dorée »

Un paysage naturel low-poly en fin d'après-midi : soleil rasant, ombres longues et bleutées, brume dorée qui efface les lointains. Règle de fond : **le décor est chaud et doux, seuls la voiture et les éléments de jeu ont des couleurs vives**. Une couleur saturée signale toujours quelque chose à faire en course.

| Élément | Couleur |
| --- | --- |
| Voiture du joueur | bleu pilote, aileron arrière et jantes jaune signal (la signature vue de dos) |
| Fantôme | blanc givré translucide, jamais coloré |
| Checkpoint à franchir / franchi | turquoise lumineux / blanc cassé éteint |
| Boosts | chevrons jaune signal |
| Vibreurs, arrivée | rouge et crème ; damier et arche crème plus haute que les checkpoints |
| Décor | herbes olive et dorées, béton crème, asphalte gris chaud |

Toutes les valeurs sont dans `client/src/game/art.ts`, source unique de la palette et de la lumière ; la mise en scène est dans `stage.ts` (rendu, soleil, ambiance, brume), `sky.ts` (dôme en dégradé, halo, disque solaire) et `landscape.ts` (vallée, bosquets, rochers, montagnes).

**Paysage.** La piste passe au fond d'une vallée : le relief est plat sur 18 m autour de la piste puis monte en collines et en hauts plateaux. Les arbres vont par bosquets, jamais à moins de 22 m de la ligne centrale ; un groupe de rochers marque l'extérieur de chaque virage ; deux couronnes de montagnes se fondent dans la brume.

**Interface.** Les jetons de la DA (encre, crème, jaune signal, turquoise et corail pour l'écart) sont dans `client/src/ui/theme.css`, partagés par le HUD (`ui/hud.ts`), le menu des fantômes, la fenêtre de pseudo et le panneau de réglages. Polices Barlow Condensed (chiffres) et Inter (texte), hébergées avec le jeu. Rien de tout cela ne touche à la physique : l'empreinte des règles et le classement sont inchangés.

Quelques choix vérifiés en jeu :

- **Soleil à 135° de la ligne droite de départ**, et non 100° comme prévu au départ : le circuit a quatre lignes droites à angle droit, et à 100° le soleil arrivait à 10° en face sur celle du retour. À 135°, il reste à au moins 45° de chacune.
- **Asphalte plus clair en matériau qu'en apparence** : la teinte visée à l'écran est #3B3A40, mais un matériau de cette couleur, éclairé puis passé au tone mapping ACES, rend presque noir.
- **Signaux sans tone mapping** (boosts, bandes des checkpoints, ciel) : ils gardent exactement leur couleur, même en plein soleil.
- **Aucun post-traitement**, densité de pixels limitée à 1,5 : budget de 60 images par seconde sur un portable.
- **Pièces des voitures fusionnées par matériau** : chaque voiture comptait 33 pièces, soit l'essentiel des appels de dessin. Mesuré après fusion : 76 à 102 appels par image (cible 120), ~150 000 triangles dont ~70 000 pour le paysage.

## Modèle 3D de la voiture

La voiture est le modèle **Low Poly F1** de *SainDeveloper*, récupéré sur [Fab](https://www.fab.com/listings/9f5e580d-e530-470e-8a16-f69dca2c19c6) (gratuit), converti du FBX vers glTF puis optimisé pour le web (textures WebP) : `client/public/models/lowpolyf1.glb`, 537 ko.

`shared/src/car-model.ts` contient les mesures relevées dans le fichier (centre et rayon de chaque roue, boîte de la coque). La physique **et** le rendu en dérivent, donc les roues affichées tombent exactement sur les roues simulées. Si le fichier est absent, des formes simples le remplacent.

## Régler la conduite

Appuie sur **T** en jeu : chaque paramètre (moteur, direction, suspension, drift, boost) est un slider qui agit immédiatement. « Copier les valeurs » exporte un JSON des changements, à reporter dans `shared/src/tuning.ts` pour en faire les nouveaux défauts — ce qui change l'empreinte des règles et ouvre un nouveau classement.

## Tests

```bash
npm test                       # tout : code de jeu puis API
npm test -w shared             # conduite, chrono, rejeu exact (sans navigateur ni base)
npm test -w server             # API sur une vraie base PostgreSQL
npm run measure -w shared      # repères de conduite sur terrain plat
```

Les tests de l'API **vident** leur base, qui doit donc être dédiée et porter un nom finissant par `_test`. Avec Docker, une fois :

```bash
docker compose exec db createdb -U timetrial timetrial_test
```

Ailleurs, indique-la avec `TEST_DATABASE_URL`.

## Prochaines étapes

- Position du joueur dans le classement quand il est hors du top 10
- Vérifier la reproductibilité sous Firefox et Safari (voir ci-dessous) ; au besoin, remplacer `Math.sin`, `atan2` et `hypot` par des versions déterministes
- Manette (la quantification des commandes est déjà en place)
- Validation des tours dans un worker, pour ne pas bloquer le serveur pendant ~200 ms

**Reproductibilité entre navigateurs.** Rapier (WebAssembly) est déterministe partout. En revanche, la physique appelle aussi `Math.sin`, `Math.atan2` et `Math.hypot`, que la norme JavaScript laisse approximer à chaque moteur. Chrome, Edge et Node partagent le même moteur (V8) : un tour joué dans Chrome est validé à la milliseconde près (vérifié). Firefox et Safari n'ont pas encore été testés.
