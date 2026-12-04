import * as THREE from "three";
import type { CarInput, Physics } from "@time-trial/shared/physics";
import { WHEELS } from "@time-trial/shared/car-model";

/**
 * Traces de pneus sur l'asphalte : purement visuelles, elles ne touchent pas à la physique.
 *
 * Une seule géométrie en anneau de MAX_SEGMENTS quadrilatères : quand elle est pleine,
 * les traces les plus anciennes sont réécrites. Un seul appel de dessin, quelle que soit
 * la longueur des traces.
 *
 * Une roue marque le sol quand elle est posée et qu'elle glisse : drift, freinage appuyé
 * ou dérapage. Les traces s'effacent au retry (R).
 */

const MAX_SEGMENTS = 3000;
const HALF_WIDTH = 0.2; // demi-largeur d'une trace (m)
/**
 * Hauteur au-dessus du point de contact : l'asphalte est dessiné à 3 cm du sol et ses
 * lignes à 4 cm (track-view.ts) ; plus bas, les traces seraient cachées sous la route.
 */
const LIFT = 0.055;
const MIN_STEP = 0.35; // longueur minimale d'un segment (m)
const MAX_JUMP = 4; // au-delà, la roue a sauté : on recommence une trace

export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private positions: Float32Array;
  private alphas: Float32Array;
  private geometry: THREE.BufferGeometry;
  private next = 0;
  private count = 0;
  /** Dernier point marqué par roue (null : la roue ne marque pas). */
  private last: (THREE.Vector3 | null)[] = WHEELS.map(() => null);
  private lastSide: THREE.Vector3[] = WHEELS.map(() => new THREE.Vector3());
  private dirty = false;

  constructor() {
    this.positions = new Float32Array(MAX_SEGMENTS * 4 * 3);
    this.alphas = new Float32Array(MAX_SEGMENTS * 4);
    const index = new Uint32Array(MAX_SEGMENTS * 6);
    for (let i = 0; i < MAX_SEGMENTS; i++) {
      const v = i * 4;
      index.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i * 6);
    }
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute("alpha", new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.setDrawRange(0, 0);

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      // Les quadrilatères sont tournés vers le bas selon le sens de la roue : sans les deux
      // faces, la carte graphique les masquerait (c'est ce qui rendait les traces invisibles).
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { color: { value: new THREE.Color(0x1d1a1f) } }]),
      vertexShader: /* glsl */ `
        attribute float alpha;
        varying float vAlpha;
        #include <fog_pars_vertex>
        void main() {
          vAlpha = alpha;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 color;
        varying float vAlpha;
        #include <fog_pars_fragment>
        void main() {
          gl_FragColor = vec4(color, vAlpha);
          #include <fog_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false; // les traces couvrent tout le circuit
    this.mesh.renderOrder = 1;
    this.mesh.name = "traces de pneus";
    this.mesh.visible = localStorage.getItem("time-trial:skids") !== "off";
  }

  get visible() {
    return this.mesh.visible;
  }

  set visible(on: boolean) {
    this.mesh.visible = on;
    localStorage.setItem("time-trial:skids", on ? "on" : "off");
  }

  /** Efface toutes les traces (retry). */
  clear() {
    this.next = 0;
    this.count = 0;
    this.last = WHEELS.map(() => null);
    this.alphas.fill(0);
    this.geometry.setDrawRange(0, 0);
    this.dirty = true;
  }

  /** À appeler après chaque pas de physique, avec la commande jouée. */
  record(physics: Physics, input: CarInput) {
    const tel = physics.telemetry();
    const vehicle = physics.vehicle;
    const v = physics.chassis.linvel();
    const speed = Math.hypot(v.x, v.z) * 3.6;
    const slip = Math.abs(tel.slipDeg);

    // Intensité de la glisse, 0 à 1 : elle règle l'opacité de la trace
    let strength = 0;
    if (tel.drifting) strength = 0.55 + 0.45 * Math.min(1, slip / 30);
    else if (speed > 25 && slip > 6 && slip < 170) strength = Math.min(1, slip / 25);
    const braking = input.brake > 0 && input.throttle === 0 && speed > 30 && slip < 90;
    if (braking) strength = Math.max(strength, 0.6);

    const rot = physics.chassis.rotation();
    const q = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w);
    const side = new THREE.Vector3(1, 0, 0).applyQuaternion(q).setY(0).normalize();

    for (let i = 0; i < WHEELS.length; i++) {
      // En drift et en dérapage, seules les roues arrière marquent ; au freinage, les quatre.
      const marks = strength > 0 && vehicle.wheelIsInContact(i) && (braking || !WHEELS[i].front);
      const contact = marks ? vehicle.wheelContactPoint(i) : null;
      if (!contact) {
        this.last[i] = null;
        continue;
      }
      const point = new THREE.Vector3(contact.x, Math.max(contact.y, 0) + LIFT, contact.z);
      const prev = this.last[i];
      if (!prev || prev.distanceTo(point) > MAX_JUMP) {
        this.last[i] = point;
        this.lastSide[i].copy(side);
        continue;
      }
      if (prev.distanceTo(point) < MIN_STEP) continue;
      this.addSegment(prev, this.lastSide[i], point, side, 0.8 * strength);
      this.last[i] = point;
      this.lastSide[i].copy(side);
    }
  }

  private addSegment(a: THREE.Vector3, sideA: THREE.Vector3, b: THREE.Vector3, sideB: THREE.Vector3, alpha: number) {
    const p = this.positions;
    const o = this.next * 12;
    const put = (k: number, c: THREE.Vector3, s: THREE.Vector3, sign: number) => {
      p[o + k * 3] = c.x + s.x * HALF_WIDTH * sign;
      p[o + k * 3 + 1] = c.y;
      p[o + k * 3 + 2] = c.z + s.z * HALF_WIDTH * sign;
    };
    put(0, a, sideA, -1);
    put(1, a, sideA, 1);
    put(2, b, sideB, -1);
    put(3, b, sideB, 1);
    this.alphas.fill(alpha, this.next * 4, this.next * 4 + 4);
    this.next = (this.next + 1) % MAX_SEGMENTS;
    this.count = Math.min(this.count + 1, MAX_SEGMENTS);
    this.dirty = true;
  }

  /** Envoie les nouveaux segments à la carte graphique (une fois par image). */
  update() {
    if (!this.dirty) return;
    this.dirty = false;
    this.geometry.setDrawRange(0, this.count * 6);
    (this.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute("alpha") as THREE.BufferAttribute).needsUpdate = true;
  }
}
