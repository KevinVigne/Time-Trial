import * as THREE from "three";
import type { Physics } from "@time-trial/shared/physics";

/**
 * Effets visuels de conduite, purement décoratifs (la physique ne les voit pas) :
 *  - étincelles quand la voiture frotte une bordure ;
 *  - poussière derrière les roues dans l'herbe ;
 *  - lignes de vitesse sur les bords de l'écran au-delà de ~170 km/h, plus marquées en boost.
 *
 * Les particules partagent un seul nuage de points (un appel de dessin) : chaque particule a
 * sa couleur, sa taille et son opacité, et s'efface en fin de vie.
 */

const MAX_PARTICLES = 900;

const VERTEX = /* glsl */ `
  attribute vec3 color;
  attribute float size;
  attribute float alpha;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = color;
    vAlpha = alpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size * (420.0 / -mv.z);
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float r = dot(d, d);
    if (r > 0.25) discard;
    gl_FragColor = vec4(vColor, vAlpha * (1.0 - r * 4.0));
  }
`;

interface Particle {
  life: number; // secondes restantes
  maxLife: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  drag: number;
  size: number;
  grow: number;
  baseAlpha: number;
}

const SPARK = new THREE.Color(1, 0.72, 0.28);
const SPARK_HOT = new THREE.Color(1, 0.95, 0.75);
const DUST = new THREE.Color(0.55, 0.5, 0.36);

export class DrivingEffects {
  readonly points: THREE.Points;
  private positions = new Float32Array(MAX_PARTICLES * 3);
  private colors = new Float32Array(MAX_PARTICLES * 3);
  private sizes = new Float32Array(MAX_PARTICLES);
  private alphas = new Float32Array(MAX_PARTICLES);
  private particles: (Particle | null)[] = new Array(MAX_PARTICLES).fill(null);
  private next = 0;
  private geometry = new THREE.BufferGeometry();
  private sparkMaterial: THREE.ShaderMaterial;
  /** Accumulateurs d'émission : un nombre de particules par seconde, pas par image. */
  private sparkDebt = 0;
  private dustDebt = 0;
  private contact = new THREE.Vector3();

  private speedCanvas: HTMLCanvasElement;
  private speedCtx: CanvasRenderingContext2D;
  private streaks: { angle: number; offset: number; length: number; speed: number }[] = [];
  private speedLevel = 0;

  constructor(container: HTMLElement) {
    this.geometry.setAttribute("position", new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute("color", new THREE.BufferAttribute(this.colors, 3));
    this.geometry.setAttribute("size", new THREE.BufferAttribute(this.sizes, 1));
    this.geometry.setAttribute("alpha", new THREE.BufferAttribute(this.alphas, 1));
    this.sparkMaterial = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geometry, this.sparkMaterial);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;

    // Lignes de vitesse : une toile 2D par-dessus le rendu, qui ne capte pas la souris
    this.speedCanvas = document.createElement("canvas");
    this.speedCanvas.className = "speed-lines";
    Object.assign(this.speedCanvas.style, {
      position: "fixed",
      inset: "0",
      width: "100%",
      height: "100%",
      pointerEvents: "none",
      zIndex: "1",
    });
    container.appendChild(this.speedCanvas);
    this.speedCtx = this.speedCanvas.getContext("2d")!;
    for (let i = 0; i < 70; i++) {
      this.streaks.push({ angle: Math.random() * Math.PI * 2, offset: Math.random(), length: 0.08 + Math.random() * 0.14, speed: 0.6 + Math.random() * 0.9 });
    }
  }

  private spawn(x: number, y: number, z: number, p: Particle, color: THREE.Color) {
    const i = this.next;
    this.next = (this.next + 1) % MAX_PARTICLES;
    this.particles[i] = p;
    this.positions.set([x, y, z], i * 3);
    this.colors.set([color.r, color.g, color.b], i * 3);
    this.sizes[i] = p.size;
    this.alphas[i] = p.baseAlpha;
  }

  /** Une fois par image, avec l'état de la voiture. */
  update(physics: Physics, dt: number, running: boolean) {
    const tel = physics.telemetry();
    const v = physics.chassis.linvel();
    const kmh = tel.speedKmh;

    if (running && dt > 0) {
      // Étincelles : jets rapides le long du frottement, qui retombent
      if (tel.scrapePoint && kmh > 40) {
        this.sparkDebt += dt * Math.min(260, 60 + kmh * 0.8);
        const s = tel.scrapePoint;
        while (this.sparkDebt >= 1) {
          this.sparkDebt--;
          const k = 0.25 + Math.random() * 0.45;
          this.spawn(s.x, s.y + 0.15 + Math.random() * 0.25, s.z, {
            life: 0.25 + Math.random() * 0.35,
            maxLife: 0.6,
            vx: v.x * k + (Math.random() - 0.5) * 6,
            vy: 1.5 + Math.random() * 4,
            vz: v.z * k + (Math.random() - 0.5) * 6,
            gravity: 14,
            drag: 2.5,
            size: 0.09 + Math.random() * 0.08,
            grow: -0.1,
            baseAlpha: 1,
          }, Math.random() < 0.3 ? SPARK_HOT : SPARK);
        }
      } else this.sparkDebt = 0;

      // Poussière : nuages lents derrière les roues arrière dans l'herbe
      if (tel.grassWheels > 0 && kmh > 15) {
        this.dustDebt += dt * Math.min(90, 10 + kmh * 0.35) * (tel.grassWheels / 4);
        while (this.dustDebt >= 1) {
          this.dustDebt--;
          const w = 2 + Math.floor(Math.random() * 2); // roues arrière
          if (!physics.vehicle.wheelIsInContact(w)) continue;
          const c = physics.vehicle.wheelContactPoint(w);
          if (!c) continue;
          this.contact.set(c.x, c.y, c.z);
          this.spawn(this.contact.x + (Math.random() - 0.5) * 0.4, this.contact.y + 0.1, this.contact.z + (Math.random() - 0.5) * 0.4, {
            life: 0.9 + Math.random() * 0.8,
            maxLife: 1.7,
            vx: v.x * 0.15 + (Math.random() - 0.5) * 1.5,
            vy: 0.6 + Math.random() * 1.2,
            vz: v.z * 0.15 + (Math.random() - 0.5) * 1.5,
            gravity: -0.2,
            drag: 1.8,
            size: 0.6 + Math.random() * 0.5,
            grow: 1.6,
            baseAlpha: 0.38,
          }, DUST);
        }
      } else this.dustDebt = 0;
    }

    // Mouvement et fondu des particules vivantes
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p) continue;
      p.life -= dt;
      if (p.life <= 0) {
        this.particles[i] = null;
        this.alphas[i] = 0;
        continue;
      }
      const f = Math.exp(-p.drag * dt);
      p.vx *= f;
      p.vz *= f;
      p.vy = p.vy * f - p.gravity * dt;
      this.positions[i * 3] += p.vx * dt;
      this.positions[i * 3 + 1] += p.vy * dt;
      this.positions[i * 3 + 2] += p.vz * dt;
      this.sizes[i] = Math.max(0.01, this.sizes[i] + p.grow * dt);
      this.alphas[i] = p.baseAlpha * Math.min(1, p.life / (p.maxLife * 0.5));
    }
    for (const name of ["position", "size", "alpha", "color"]) this.geometry.getAttribute(name).needsUpdate = true;

    this.drawSpeedLines(running ? kmh : 0, tel.boost > 0, dt);
  }

  /** Efface tout (retry, retour au menu). */
  clear() {
    this.particles.fill(null);
    this.alphas.fill(0);
    this.geometry.getAttribute("alpha").needsUpdate = true;
    this.speedLevel = 0;
    this.drawSpeedLines(0, false, 0);
  }

  private drawSpeedLines(kmh: number, boost: boolean, dt: number) {
    const target = Math.min(1, Math.max(0, (kmh - 170) / 180)) + (boost && kmh > 80 ? 0.4 : 0);
    this.speedLevel += (target - this.speedLevel) * (1 - Math.exp(-4 * dt));
    const c = this.speedCanvas;
    const w = Math.round(c.clientWidth * 0.5);
    const h = Math.round(c.clientHeight * 0.5);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const ctx = this.speedCtx;
    ctx.clearRect(0, 0, w, h);
    if (this.speedLevel < 0.02) return;
    const cx = w / 2;
    const cy = h * 0.45;
    const reach = Math.hypot(w, h) * 0.5;
    ctx.lineCap = "round";
    for (const s of this.streaks) {
      s.offset += dt * s.speed * (0.8 + this.speedLevel * 2.2);
      if (s.offset > 1) {
        s.offset -= 1;
        s.angle = Math.random() * Math.PI * 2;
      }
      // Seulement sur les bords : le centre (la piste, la voiture) reste net
      const r0 = reach * (0.55 + s.offset * 0.45);
      const r1 = r0 + reach * s.length * (0.5 + this.speedLevel);
      const dx = Math.cos(s.angle);
      const dy = Math.sin(s.angle);
      const a = Math.min(0.6, this.speedLevel * 0.5) * Math.sin(Math.PI * s.offset);
      ctx.strokeStyle = `rgba(255, 248, 230, ${a.toFixed(3)})`;
      ctx.lineWidth = 1 + this.speedLevel * 1.5;
      ctx.beginPath();
      ctx.moveTo(cx + dx * r0, cy + dy * r0);
      ctx.lineTo(cx + dx * r1, cy + dy * r1);
      ctx.stroke();
    }
  }
}
