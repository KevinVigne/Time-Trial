import * as THREE from "three";
import type { Physics } from "@time-trial/shared/physics";
import { GROUND_UNDER_ELEVATED } from "@time-trial/shared/physics";
import type { Gate, Obstacle, Sample, Track } from "@time-trial/shared/track";
import { BORDER_PROFILE, BORDER_WIDTH, borderRuns, lateralPoint, ribbon, roadNormal, roadsOf } from "@time-trial/shared/track";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { DECOR, GAME, LIGHT } from "./art";

const css = (hex: number) => `#${hex.toString(16).padStart(6, "0")}`;
const CHECKER_DARK = css(GAME.checkerDark);
const CHECKER_LIGHT = css(GAME.kerbCream);
const BOOST_GROUND = "#2b2a30";
const BOOST_CHEVRON = css(GAME.signalYellow);
/** Longueur d'un bloc rouge ou crème des vibreurs et des bordures (m). */
const KERB_BLOCK = 3;

/**
 * Bande de sol entre deux décalages latéraux, le long de la ligne centrale.
 * `color(i)` permet de colorer chaque tronçon (ex. vibreurs rouge/blanc).
 */
function strip(
  samples: Sample[],
  latA: number,
  latB: number,
  y: number,
  filter: (i: number) => boolean = () => true,
  color?: (i: number) => THREE.Color,
): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const nor: number[] = [];
  // Point de la surface (pente et dévers compris), relevé de `y` pour passer au-dessus
  const point = (s: Sample, lat: number) => {
    const p = lateralPoint(s, lat);
    return [p.x, p.y + y, p.z];
  };
  // Normale de la route à chaque échantillon (moyenne des deux voisins) : ombrage lisse,
  // sans facettes d'un tronçon à l'autre.
  const normals = samples.map((_, i) => {
    const n = roadNormal(samples[Math.max(0, i - 1)], samples[Math.min(samples.length - 1, i + 1)]);
    return [n.x, n.y, n.z];
  });
  for (let i = 0; i < samples.length - 1; i++) {
    if (!filter(i)) continue;
    const a = samples[i];
    const b = samples[i + 1];
    const a1 = point(a, latA);
    const a2 = point(a, latB);
    const b1 = point(b, latA);
    const b2 = point(b, latB);
    // Ordre des sommets choisi pour que la normale pointe vers le haut quel que soit le signe
    if (latA > latB) pos.push(...a1, ...a2, ...b1, ...b1, ...a2, ...b2);
    else pos.push(...a2, ...a1, ...b2, ...b2, ...a1, ...b1);
    const na = normals[i];
    const nb = normals[i + 1];
    nor.push(...na, ...na, ...nb, ...nb, ...na, ...nb);
    if (color) {
      const c = color(i);
      for (let k = 0; k < 6; k++) col.push(c.r, c.g, c.b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  if (color) geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  return geo;
}

/**
 * Rectangle posé sur la route (boost, bande de checkpoint) : il épouse la pente et le
 * dévers. Centré en `s` le long de la piste et en `lateral` en travers ; UV de 0 à 1.
 */
function surfacePatch(track: Track, s: number, halfLength: number, lateral: number, halfWidth: number, lift: number) {
  const steps = Math.max(2, Math.ceil(halfLength));
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const along = s - halfLength + 2 * halfLength * t;
    for (const [k, side] of [
      [0, 1],
      [1, -1],
    ] as const) {
      const p = track.poseAt(along, lateral + side * halfWidth);
      pos.push(p.x, p.y + lift, p.z);
      uv.push(k, 1 - t); // le haut de la texture vers l'arrière : les chevrons pointent vers l'avant
    }
    if (i < steps) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); // face vers le haut
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext("2d")!);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function obstacleGeometry(o: Obstacle): THREE.BufferGeometry {
  switch (o.shape.type) {
    case "box":
      return new THREE.BoxGeometry(o.shape.hx * 2, o.shape.hy * 2, o.shape.hz * 2);
    case "cylinder":
      return new THREE.CylinderGeometry(o.shape.radius, o.shape.radius, o.shape.halfHeight * 2, 20);
    case "cone":
      return new THREE.ConeGeometry(o.shape.radius, o.shape.halfHeight * 2, 16);
  }
}

/**
 * Couleur d'un obstacle (DA) : ce qui peut bouger est vif (cônes jaune signal, caisses
 * ocre), ce qui est fixe appartient au décor (béton crème).
 */
function obstacleColor(o: Obstacle): number {
  if (!o.dynamic) return DECOR.concrete;
  return o.shape.type === "cone" ? GAME.signalYellow : DECOR.rock;
}

// Checkpoint à franchir : la seule touche turquoise de la piste. Franchi : il s'éteint.
const CHECKPOINT_PENDING = GAME.checkpoint;
const GATE_HEIGHT = 5;
const CHECKPOINT_PASSED = GAME.checkpointPassed;
/** L'arche d'arrivée est plus haute que les checkpoints : on la repère de loin. */
const FINISH_HEIGHT = 6.5;

/** Rendu du circuit : route, vibreurs, murs, boosts, checkpoints, obstacles. */
export class TrackView {
  readonly group = new THREE.Group();
  /** Un mesh par obstacle mobile, dans l'ordre de `physics.props`. */
  private propMeshes: THREE.Mesh[] = [];
  private physics: Physics;
  private boostTexture: THREE.Texture;
  private checkpointMaterials: THREE.Material[][] = [];
  private checkpointsPassed = -1;

  private track: Track;

  constructor(track: Track, physics: Physics) {
    this.physics = physics;
    this.track = track;
    const { samples, width } = track;
    const hw = width / 2;

    // Route
    const road = new THREE.Mesh(
      strip(samples, hw, -hw, 0.03),
      new THREE.MeshStandardMaterial({ color: DECOR.asphalt, roughness: 0.95 }),
    );
    road.receiveShadow = true;
    this.group.add(road);

    // Lignes de bord blanches
    const lineMat = new THREE.MeshStandardMaterial({ color: DECOR.paint, roughness: 0.8 });
    for (const side of [1, -1]) {
      const line = new THREE.Mesh(strip(samples, side * (hw - 0.4), side * (hw - 0.65), 0.04), lineMat);
      line.receiveShadow = true;
      this.group.add(line);
    }
    // Pointillés au centre sur les lignes droites
    const dash = new THREE.Mesh(
      strip(samples, 0.12, -0.12, 0.04, (i) => !samples[i + 1].curved && i % 3 === 0),
      lineMat,
    );
    this.group.add(dash);

    // Embranchements (raccourcis) : asphalte avec marquage, ou terre battue sans marquage pour
    // les chemins cachés ; juste sous la piste, qui recouvre les jonctions.
    for (const b of track.branches) {
      const bhw = b.width / 2;
      const mesh = new THREE.Mesh(
        strip(b.samples, bhw, -bhw, 0.025),
        new THREE.MeshStandardMaterial({ color: b.surface === "dirt" ? DECOR.dirt : DECOR.asphalt, roughness: 1 }),
      );
      mesh.receiveShadow = true;
      this.group.add(mesh);
      if (!b.hidden) {
        for (const side of [1, -1]) {
          this.group.add(new THREE.Mesh(strip(b.samples, side * (bhw - 0.3), side * (bhw - 0.5), 0.035), lineMat));
        }
      }
    }

    // Couleurs des bordures (rouge/crème par blocs dans les virages)
    const red = new THREE.Color(GAME.kerbRed);
    const white = new THREE.Color(GAME.kerbCream);

    // Ligne de départ en damier
    const checker = canvasTexture(256, 32, (ctx) => {
      for (let x = 0; x < 16; x++)
        for (let y = 0; y < 2; y++) {
          ctx.fillStyle = (x + y) % 2 ? CHECKER_DARK : CHECKER_LIGHT;
          ctx.fillRect(x * 16, y * 16, 16, 16);
        }
    });
    const startGeo = new THREE.PlaneGeometry(width, width / 8);
    startGeo.rotateX(-Math.PI / 2);
    const start = new THREE.Mesh(startGeo, new THREE.MeshStandardMaterial({ map: checker, roughness: 0.8 }));
    start.position.set(track.finishLine.x, track.finishLine.y + 0.045, track.finishLine.z);
    start.rotation.y = track.finishLine.yaw;
    start.receiveShadow = true;
    this.group.add(start);
    this.addFinishArch(track.finishLine, checker);

    // Checkpoints : une bande au sol entre deux poteaux, qui verdissent au passage.
    for (const gate of track.checkpoints) this.addCheckpoint(gate);

    // Bordures style Trackmania : un ruban continu de chaque côté (face inclinée, dessus
    // arrondi, flanc). Rouge/crème par blocs dans les virages, béton crème en ligne droite.
    const borderMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
    const concrete = new THREE.Color(DECOR.concrete);
    // Interrompues là où un embranchement s'ouvre (borderRuns)
    const roads = roadsOf(track);
    for (const road of roads) {
      for (const side of [1, -1] as const) {
        for (const [a, b] of borderRuns(roads, road, side)) {
          const run = road.samples.slice(a, b + 1);
          const { vertices, indices } = ribbon(run, BORDER_PROFILE, side, road.halfWidth);
          const m = BORDER_PROFILE.length;
          const colors: number[] = [];
          for (const p of run) {
            const c = p.curved ? (Math.floor(p.s / KERB_BLOCK) % 2 === 0 ? red : white) : concrete;
            for (let k = 0; k < m; k++) colors.push(c.r, c.g, c.b);
          }
          let geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
          geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
          geo.setIndex(indices);
          geo = toCreasedNormals(geo, Math.PI / 5); // arêtes du profil nettes, courbe de la piste lisse
          const border = new THREE.Mesh(geo, borderMat);
          border.castShadow = true;
          border.receiveShadow = true;
          this.group.add(border);
        }
      }
    }

    // Parties surélevées : tablier sous la route et piliers jusqu'au sol
    if (track.elevated) this.addSupports(track);

    // Boosts : chevrons jaune signal qui défilent vers l'avant
    this.boostTexture = canvasTexture(64, 64, (ctx) => {
      ctx.fillStyle = BOOST_GROUND;
      ctx.fillRect(0, 0, 64, 64);
      ctx.strokeStyle = BOOST_CHEVRON;
      ctx.lineWidth = 9;
      ctx.lineCap = "round";
      ctx.beginPath(); // chevron pointant vers le bas du canvas = vers l'avant de la piste
      ctx.moveTo(10, 18);
      ctx.lineTo(32, 44);
      ctx.lineTo(54, 18);
      ctx.stroke();
    });
    this.boostTexture.wrapS = this.boostTexture.wrapT = THREE.RepeatWrapping;
    // Sans tone mapping : un signal garde exactement sa couleur, même en plein soleil.
    const boostMat = new THREE.MeshBasicMaterial({ map: this.boostTexture, toneMapped: false });
    for (const p of track.boostPads) {
      this.boostTexture.repeat.set(1, p.halfLength / p.halfWidth);
      // Sur un embranchement (plat) : un simple rectangle posé au sol, dans l'axe
      const geo =
        p.branch === undefined
          ? surfacePatch(track, p.s, p.halfLength, p.lateral, p.halfWidth, 0.06)
          : new THREE.PlaneGeometry(p.halfWidth * 2, p.halfLength * 2).rotateX(-Math.PI / 2).rotateY(p.yaw + Math.PI).translate(p.x, p.y + 0.05, p.z);
      this.group.add(new THREE.Mesh(geo, boostMat));
    }

    // Obstacles
    const staticObstacles = track.obstacles.filter((o) => !o.dynamic);
    for (const o of staticObstacles) {
      const mesh = new THREE.Mesh(
        obstacleGeometry(o),
        new THREE.MeshStandardMaterial({ color: obstacleColor(o), roughness: 0.7 }),
      );
      mesh.position.set(o.x, o.y, o.z);
      mesh.rotation.y = o.yaw;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    for (const { obstacle } of physics.props) {
      const mesh = new THREE.Mesh(
        obstacleGeometry(obstacle),
        new THREE.MeshStandardMaterial({ color: obstacleColor(obstacle), roughness: 0.8 }),
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.propMeshes.push(mesh);
    }
    this.update(0);
  }

  /**
   * Sous la route : un tablier (flancs et dessous, 0,8 m d'épaisseur) et des piliers tous
   * les 14 m là où elle passe au-dessus du sol. Pas de pilier qui traverserait une portion
   * de route plus basse (sous un pont, la route du dessous reste dégagée).
   */
  private addSupports(track: Track) {
    const { samples } = track;
    const half = track.width / 2 + BORDER_WIDTH;
    const ground = GROUND_UNDER_ELEVATED;
    const deckMat = new THREE.MeshStandardMaterial({ color: DECOR.concrete, roughness: 0.85 });
    const pos: number[] = [];
    const quad = (a: number[], b: number[], c: number[], d: number[]) => pos.push(...a, ...b, ...c, ...c, ...b, ...d);
    const at = (p: Sample, lat: number, dy: number) => {
      const v = lateralPoint(p, lat);
      return [v.x, v.y + dy, v.z];
    };
    const DECK = 0.9; // jusqu'au bas du flanc des bordures
    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      if (Math.min(a.y, b.y) - ground < 0.5) continue;
      // Dessous (les flancs sont ceux des bordures)
      quad(at(a, half, -DECK), at(b, half, -DECK), at(a, -half, -DECK), at(b, -half, -DECK));
    }
    const deckGeo = new THREE.BufferGeometry();
    deckGeo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    deckGeo.computeVertexNormals();
    const deck = new THREE.Mesh(deckGeo, new THREE.MeshStandardMaterial({ color: DECOR.concrete, roughness: 0.85, side: THREE.DoubleSide }));
    deck.castShadow = true;
    deck.receiveShadow = true;
    this.group.add(deck);

    // Piliers
    const pillars: THREE.Matrix4[] = [];
    const blocked = (p: Sample) =>
      samples.some(
        (o) => Math.abs(o.s - p.s) > 30 && o.y < p.y - 2 && Math.hypot(o.x - p.x, o.z - p.z) < half + 3,
      );
    for (let i = 0; i < samples.length; i += 7) {
      const p = samples[i];
      const bottom = p.y - DECK;
      if (bottom - ground < 1 || blocked(p)) continue;
      const h = bottom - ground;
      pillars.push(
        new THREE.Matrix4().compose(
          new THREE.Vector3(p.x, ground + h / 2, p.z),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw),
          new THREE.Vector3(2.2, h, 1.6),
        ),
      );
    }
    if (pillars.length) {
      const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), deckMat, pillars.length);
      pillars.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  /** Une porte de checkpoint : bande au sol et arche, pour la repérer de loin. */
  private addCheckpoint(gate: Gate) {
    const bandMat = new THREE.MeshBasicMaterial({
      color: CHECKPOINT_PENDING,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      toneMapped: false, // signal : couleur exacte
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: CHECKPOINT_PENDING,
      roughness: 0.4,
      emissive: new THREE.Color(CHECKPOINT_PENDING),
      emissiveIntensity: LIGHT.signalGlow, // vif même à l'ombre
    });

    const band = new THREE.Mesh(surfacePatch(this.track, gate.s, 1, 0, gate.halfWidth, 0.055), bandMat);
    this.group.add(band);

    // Arche : deux montants et une traverse, inclinée avec le dévers.
    const arch = new THREE.Group();
    arch.position.set(gate.x, gate.y, gate.z);
    arch.rotation.set(0, gate.yaw, -gate.bank, "YXZ");
    const postGeo = new THREE.BoxGeometry(0.5, GATE_HEIGHT, 0.5);
    for (const side of [1, -1]) {
      const post = new THREE.Mesh(postGeo, frameMat);
      // Dans le repère de l'arche, l'axe x suit la largeur de la piste.
      post.position.set(gate.halfWidth * side, GATE_HEIGHT / 2, 0);
      post.castShadow = true;
      arch.add(post);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(gate.halfWidth * 2 + 0.5, 0.7, 0.5), frameMat);
    beam.position.set(0, GATE_HEIGHT - 0.35, 0);
    beam.castShadow = true;
    arch.add(beam);
    this.group.add(arch);

    this.checkpointMaterials.push([bandMat, frameMat]);
  }

  /** Les checkpoints franchis s'éteignent : turquoise = encore à faire. */
  setCheckpointsPassed(count: number) {
    if (count === this.checkpointsPassed) return;
    this.checkpointsPassed = count;
    this.checkpointMaterials.forEach((mats, i) => {
      const passed = i < count;
      for (const m of mats) {
        const mat = m as THREE.MeshStandardMaterial;
        mat.color.setHex(passed ? CHECKPOINT_PASSED : CHECKPOINT_PENDING);
        if (mat.emissive) mat.emissiveIntensity = passed ? 0 : LIGHT.signalGlow;
        if (mat instanceof THREE.MeshBasicMaterial) mat.opacity = passed ? 0.25 : 0.45;
      }
    });
  }

  /** Arche d'arrivée : béton crème, plus haute que les checkpoints, bandeau en damier. */
  private addFinishArch(gate: Gate, checker: THREE.Texture) {
    const concrete = new THREE.MeshStandardMaterial({ color: DECOR.concrete, roughness: 0.8 });
    const arch = new THREE.Group();
    arch.position.set(gate.x, gate.y, gate.z);
    arch.rotation.set(0, gate.yaw, -gate.bank, "YXZ");
    const span = gate.halfWidth * 2;
    for (const side of [1, -1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.8, FINISH_HEIGHT, 0.8), concrete);
      post.position.set((gate.halfWidth + 0.4) * side, FINISH_HEIGHT / 2, 0);
      post.castShadow = true;
      arch.add(post);
    }
    const bannerTex = checker.clone();
    bannerTex.wrapS = THREE.RepeatWrapping;
    bannerTex.repeat.set(1, 1);
    bannerTex.needsUpdate = true;
    const banner = new THREE.Mesh(new THREE.BoxGeometry(span + 1.6, 1.1, 0.4), [
      concrete,
      concrete,
      concrete,
      concrete,
      new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.8 }),
      new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.8 }),
    ]);
    banner.position.set(0, FINISH_HEIGHT - 0.55, 0);
    banner.castShadow = true;
    arch.add(banner);
    this.group.add(arch);
  }

  update(dt: number) {
    this.boostTexture.offset.y += dt * 2.5;
    // Les corps physiques sont recréés à chaque reset : on les relit à chaque image.
    const props = this.physics.props;
    for (let i = 0; i < this.propMeshes.length; i++) {
      const mesh = this.propMeshes[i];
      const body = props[i].body;
      const t = body.translation();
      const r = body.rotation();
      mesh.position.set(t.x, t.y, t.z);
      mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }
}
