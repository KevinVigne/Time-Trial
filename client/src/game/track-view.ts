import * as THREE from "three";
import type { Physics } from "@time-trial/shared/physics";
import type { Gate, Obstacle, Sample, Track } from "@time-trial/shared/track";
import { leftOf } from "@time-trial/shared/track";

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
  const point = (s: Sample, lat: number) => {
    const l = leftOf(s.yaw);
    return [s.x + l.x * lat, y, s.z + l.z * lat];
  };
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
    if (color) {
      const c = color(i);
      for (let k = 0; k < 6; k++) col.push(c.r, c.g, c.b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  if (color) geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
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

function obstacleColor(o: Obstacle): number {
  if (o.shape.type === "cone") return 0xff7a1a;
  if (o.shape.type === "cylinder") return 0xf2c230;
  return o.dynamic ? 0xb07a45 : 0x8a8f98;
}

const CHECKPOINT_PENDING = 0x3aa0ff;
const GATE_HEIGHT = 5;
const CHECKPOINT_PASSED = 0x37d67a;

/** Rendu du circuit : route, vibreurs, murs, boosts, checkpoints, obstacles. */
export class TrackView {
  readonly group = new THREE.Group();
  /** Un mesh par obstacle mobile, dans l'ordre de `physics.props`. */
  private propMeshes: THREE.Mesh[] = [];
  private physics: Physics;
  private boostTexture: THREE.Texture;
  private checkpointMaterials: THREE.Material[][] = [];
  private checkpointsPassed = -1;

  constructor(track: Track, physics: Physics) {
    this.physics = physics;
    const { samples, width } = track;
    const hw = width / 2;

    // Route
    const road = new THREE.Mesh(
      strip(samples, hw, -hw, 0.03),
      new THREE.MeshStandardMaterial({ color: 0x3a3d44, roughness: 0.95 }),
    );
    road.receiveShadow = true;
    this.group.add(road);

    // Lignes de bord blanches
    const lineMat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.8 });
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

    // Vibreurs rouge/blanc dans les virages
    const red = new THREE.Color(0xd62828);
    const white = new THREE.Color(0xf5f5f5);
    const kerbMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 });
    for (const side of [1, -1]) {
      const kerb = new THREE.Mesh(
        strip(
          samples,
          side * hw,
          side * (hw - 1),
          0.05,
          (i) => samples[i + 1].curved,
          (i) => (i % 2 === 0 ? red : white),
        ),
        kerbMat,
      );
      kerb.receiveShadow = true;
      this.group.add(kerb);
    }

    // Ligne de départ en damier
    const checker = canvasTexture(256, 32, (ctx) => {
      for (let x = 0; x < 16; x++)
        for (let y = 0; y < 2; y++) {
          ctx.fillStyle = (x + y) % 2 ? "#111" : "#fff";
          ctx.fillRect(x * 16, y * 16, 16, 16);
        }
    });
    const startGeo = new THREE.PlaneGeometry(width, width / 8);
    startGeo.rotateX(-Math.PI / 2);
    const start = new THREE.Mesh(startGeo, new THREE.MeshStandardMaterial({ map: checker, roughness: 0.8 }));
    start.position.set(track.finishLine.x, 0.045, track.finishLine.z);
    start.rotation.y = track.finishLine.yaw;
    start.receiveShadow = true;
    this.group.add(start);

    // Checkpoints : une bande au sol entre deux poteaux, qui verdissent au passage.
    for (const gate of track.checkpoints) this.addCheckpoint(gate);

    // Murs (instanciés) : rouge/blanc dans les virages, béton en ligne droite
    const wallMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ roughness: 0.8 }),
      track.walls.length,
    );
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const concrete = new THREE.Color(0xc9ccd1);
    track.walls.forEach((w, i) => {
      q.setFromAxisAngle(up, w.yaw);
      m.compose(
        new THREE.Vector3(w.x, track.wallHeight / 2, w.z),
        q,
        new THREE.Vector3(track.wallThickness, track.wallHeight, w.halfLength * 2),
      );
      wallMesh.setMatrixAt(i, m);
      wallMesh.setColorAt(i, w.curved ? (Math.floor(i / 2) % 2 ? red : white) : concrete);
    });
    wallMesh.castShadow = true;
    wallMesh.receiveShadow = true;
    this.group.add(wallMesh);

    // Boosts : chevrons lumineux qui défilent vers l'avant
    this.boostTexture = canvasTexture(64, 64, (ctx) => {
      ctx.fillStyle = "#0a6f8f";
      ctx.fillRect(0, 0, 64, 64);
      ctx.strokeStyle = "#7ff6ff";
      ctx.lineWidth = 9;
      ctx.lineCap = "round";
      ctx.beginPath(); // chevron pointant vers le bas du canvas = vers l'avant de la piste
      ctx.moveTo(10, 18);
      ctx.lineTo(32, 44);
      ctx.lineTo(54, 18);
      ctx.stroke();
    });
    this.boostTexture.wrapS = this.boostTexture.wrapT = THREE.RepeatWrapping;
    const boostMat = new THREE.MeshBasicMaterial({ map: this.boostTexture });
    for (const p of track.boostPads) {
      const geo = new THREE.PlaneGeometry(p.halfWidth * 2, p.halfLength * 2);
      geo.rotateX(-Math.PI / 2);
      this.boostTexture.repeat.set(1, p.halfLength / p.halfWidth);
      const pad = new THREE.Mesh(geo, boostMat);
      pad.position.set(p.x, 0.06, p.z);
      pad.rotation.y = p.yaw;
      this.group.add(pad);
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

  /** Une porte de checkpoint : bande au sol et arche, pour la repérer de loin. */
  private addCheckpoint(gate: Gate) {
    const bandMat = new THREE.MeshBasicMaterial({
      color: CHECKPOINT_PENDING,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: CHECKPOINT_PENDING,
      roughness: 0.4,
      emissive: new THREE.Color(CHECKPOINT_PENDING),
      emissiveIntensity: 0.35,
    });

    const bandGeo = new THREE.PlaneGeometry(gate.halfWidth * 2, 2);
    bandGeo.rotateX(-Math.PI / 2);
    const band = new THREE.Mesh(bandGeo, bandMat);
    band.position.set(gate.x, 0.055, gate.z);
    band.rotation.y = gate.yaw;
    this.group.add(band);

    // Arche : deux montants et une traverse.
    const arch = new THREE.Group();
    arch.position.set(gate.x, 0, gate.z);
    arch.rotation.y = gate.yaw;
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

  /** Colore en vert les checkpoints déjà franchis pendant le tour en cours. */
  setCheckpointsPassed(count: number) {
    if (count === this.checkpointsPassed) return;
    this.checkpointsPassed = count;
    this.checkpointMaterials.forEach((mats, i) => {
      const color = i < count ? CHECKPOINT_PASSED : CHECKPOINT_PENDING;
      for (const m of mats) {
        const mat = m as THREE.MeshStandardMaterial;
        mat.color.setHex(color);
        if (mat.emissive) mat.emissive.setHex(color);
      }
    });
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
