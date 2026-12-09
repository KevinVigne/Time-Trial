/**
 * Moteur de F1 actuelle (V6 1,6 L turbo hybride), synthétisé avec Web Audio.
 *
 * Ce qui fait ce son, et comment on le reproduit :
 *  - allumage : un V6 quatre temps fait 3 explosions par tour de vilebrequin. À 12 000 tr/min,
 *    600 explosions par seconde : la note de base (600 Hz) ; au ralenti (4 000 tr/min), 200 Hz.
 *    Une onde périodique riche en harmoniques basses donne le corps du moteur ;
 *  - grain : du bruit filtré dont le volume bat au rythme des explosions (modulation
 *    d'amplitude) : le côté rauque, « râpeux » ;
 *  - demi-ordre : une composante à la moitié de la note de base (irrégularité des cylindres),
 *    discrète, qui épaissit le bas du régime ;
 *  - échappement : une résonance autour de 1,1 kHz et un filtre qui s'ouvre avec les gaz ;
 *  - turbo : un sifflement aigu (2,5 à 8 kHz) qui suit la pression, lente à monter (temps de
 *    réponse du turbo) et qui retombe au lever de pied ;
 *  - soupape de décharge : un souffle bref au lever de pied à haut régime ;
 *  - MGU-K (moteur électrique lié au vilebrequin) : un gémissement fin, 7 fois la note de base ;
 *  - décélération : pétarades irrégulières dans l'échappement, pied levé à haut régime ;
 *  - rapports : passage quasi instantané (boîte « seamless ») : 35 ms de coupure, le régime
 *    retombe d'un coup ; au rétrogradage, un petit coup de gaz.
 */

const IDLE_RPM = 4000;
const MAX_RPM = 12500;
/** Explosions par tour de vilebrequin d'un V6 quatre temps. */
const FIRINGS_PER_REV = 3;

/** Harmoniques de la note de base (amplitude), pour l'onde périodique du moteur. */
const HARMONICS = [0, 1, 0.55, 0.42, 0.3, 0.22, 0.16, 0.12, 0.08, 0.06, 0.05, 0.035, 0.025];

export class F1Engine {
  private body: OscillatorNode;
  private half: OscillatorNode;
  private halfGain: GainNode;
  private raspCarrier: OscillatorNode;
  private raspDepth: GainNode;
  private raspGain: GainNode;
  private raspFilter: BiquadFilterNode;
  private exhaust: BiquadFilterNode;
  private tone: BiquadFilterNode;
  private engineGain: GainNode;
  private turbo: OscillatorNode[];
  private turboGain: GainNode;
  private mguk: OscillatorNode;
  private mgukGain: GainNode;
  private output: GainNode;

  private boost = 0; // pression du turbo, 0 à 1
  private lastThrottle = 0;
  private cutUntil = 0;
  private popTimer = 0;

  constructor(
    private ctx: AudioContext,
    destination: AudioNode,
    private noise: AudioBuffer,
  ) {
    this.output = ctx.createGain();
    this.output.gain.value = 1;
    this.output.connect(destination);

    // Chaîne commune : échappement (résonance) puis tonalité (s'ouvre avec les gaz)
    this.exhaust = ctx.createBiquadFilter();
    this.exhaust.type = "peaking";
    this.exhaust.frequency.value = 1100;
    this.exhaust.Q.value = 1.6;
    this.exhaust.gain.value = 7;
    this.tone = ctx.createBiquadFilter();
    this.tone.type = "lowpass";
    this.tone.Q.value = 0.9;
    this.tone.frequency.value = 2500;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    const shaper = ctx.createWaveShaper();
    shaper.curve = softClip(2.2);
    shaper.oversample = "4x";
    this.exhaust.connect(shaper).connect(this.tone).connect(this.engineGain).connect(this.output);

    // Corps : onde périodique à la fréquence d'allumage
    const real = new Float32Array(HARMONICS.length);
    const imag = Float32Array.from(HARMONICS);
    const wave = ctx.createPeriodicWave(real, imag);
    this.body = ctx.createOscillator();
    this.body.setPeriodicWave(wave);
    const bodyGain = ctx.createGain();
    bodyGain.gain.value = 0.5;
    this.body.connect(bodyGain).connect(this.exhaust);
    this.body.start();

    // Demi-ordre : épaisseur dans le bas du régime
    this.half = ctx.createOscillator();
    this.half.type = "triangle";
    this.halfGain = ctx.createGain();
    this.halfGain.gain.value = 0.18;
    this.half.connect(this.halfGain).connect(this.exhaust);
    this.half.start();

    // Grain : bruit dont l'amplitude bat à la fréquence d'allumage
    const raspSrc = ctx.createBufferSource();
    raspSrc.buffer = noise;
    raspSrc.loop = true;
    this.raspFilter = ctx.createBiquadFilter();
    this.raspFilter.type = "bandpass";
    this.raspFilter.Q.value = 1.2;
    this.raspGain = ctx.createGain();
    this.raspGain.gain.value = 0.25; // valeur moyenne, modulée ci-dessous
    this.raspCarrier = ctx.createOscillator();
    this.raspCarrier.type = "sawtooth";
    this.raspDepth = ctx.createGain();
    this.raspDepth.gain.value = 0.22;
    this.raspCarrier.connect(this.raspDepth).connect(this.raspGain.gain);
    raspSrc.connect(this.raspFilter).connect(this.raspGain).connect(this.exhaust);
    raspSrc.start(0, Math.random() * 1.5);
    this.raspCarrier.start();

    // Turbo : deux sinus proches (léger battement), à part de la chaîne d'échappement
    this.turboGain = ctx.createGain();
    this.turboGain.gain.value = 0;
    this.turbo = [1, 1.013].map((k) => {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.value = 2500 * k;
      o.connect(this.turboGain);
      o.start();
      return o;
    });
    this.turboGain.connect(this.output);

    // MGU-K : gémissement électrique fin
    this.mguk = ctx.createOscillator();
    this.mguk.type = "triangle";
    this.mgukGain = ctx.createGain();
    this.mgukGain.gain.value = 0;
    this.mguk.connect(this.mgukGain).connect(this.output);
    this.mguk.start();
  }

  /**
   * @param rpm01 régime, 0 (ralenti) à 1 (rupteur)
   * @param throttle accélérateur, 0 à 1
   */
  update(rpm01: number, throttle: number, dt: number) {
    const now = this.ctx.currentTime;
    const rpm = IDLE_RPM + rpm01 * (MAX_RPM - IDLE_RPM);
    const firing = (rpm / 60) * FIRINGS_PER_REV;
    const cut = now < this.cutUntil;
    const load = cut ? 0 : throttle;

    this.body.frequency.setTargetAtTime(firing, now, 0.012);
    this.half.frequency.setTargetAtTime(firing / 2, now, 0.012);
    this.raspCarrier.frequency.setTargetAtTime(firing, now, 0.012);
    this.raspFilter.frequency.setTargetAtTime(1200 + firing * 2.2, now, 0.03);
    this.mguk.frequency.setTargetAtTime(firing * 7, now, 0.02);

    // Plus de gaz : plus fort, plus brillant, plus de grain
    this.tone.frequency.setTargetAtTime(load > 0 ? 2200 + rpm01 * 5200 : 900 + rpm01 * 1200, now, 0.04);
    this.engineGain.gain.setTargetAtTime(load > 0 ? 0.26 + rpm01 * 0.1 : 0.11, now, cut ? 0.006 : 0.05);
    this.raspDepth.gain.setTargetAtTime(load > 0 ? 0.22 + rpm01 * 0.1 : 0.08, now, 0.05);
    this.halfGain.gain.setTargetAtTime(0.22 - rpm01 * 0.12, now, 0.1);

    // Turbo : la pression monte avec gaz × régime, avec retard ; retombe vite au lever de pied
    const target = load * Math.min(1, 0.25 + rpm01);
    this.boost += (target - this.boost) * (1 - Math.exp(-(target > this.boost ? 2.2 : 6) * dt));
    for (const [i, o] of this.turbo.entries()) o.frequency.setTargetAtTime((2500 + this.boost * 5500) * (i ? 1.013 : 1), now, 0.05);
    this.turboGain.gain.setTargetAtTime(this.boost * 0.035, now, 0.05);
    this.mgukGain.gain.setTargetAtTime(0.012 + load * rpm01 * 0.02, now, 0.08);

    // Lever de pied à haut régime : souffle de la soupape de décharge
    if (this.lastThrottle > 0.5 && throttle < 0.1 && this.boost > 0.4) this.blowOff(this.boost);
    this.lastThrottle = throttle;

    // Pétarades en décélération
    if (throttle < 0.1 && rpm01 > 0.45) {
      this.popTimer -= dt;
      if (this.popTimer <= 0) {
        this.pop(0.4 + Math.random() * 0.6 * rpm01);
        this.popTimer = 0.04 + Math.random() * 0.22;
      }
    } else this.popTimer = 0.15;
  }

  /** Passage de rapport : coupure très brève (boîte « seamless »). */
  shift(up: boolean) {
    const now = this.ctx.currentTime;
    if (up) {
      this.cutUntil = now + 0.035;
    } else {
      // Rétrogradage : petit coup de gaz automatique
      this.pop(0.5);
    }
  }

  private blowOff(strength: number) {
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = "bandpass";
    f.Q.value = 0.8;
    f.frequency.setValueAtTime(4200, t);
    f.frequency.exponentialRampToValueAtTime(1800, t + 0.35);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.12 * strength, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.4);
    src.connect(f).connect(g).connect(this.output);
    src.start(t, Math.random());
    src.stop(t + 0.45);
  }

  /** Pétarade : claquement grave et bref dans l'échappement. */
  private pop(strength: number) {
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = 700 + Math.random() * 900;
    f.Q.value = 2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22 * strength, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05 + Math.random() * 0.04);
    src.connect(f).connect(g).connect(this.output);
    src.start(t, Math.random() * 1.8);
    src.stop(t + 0.12);
  }

  /** Coupe tout (retry, menu). */
  silence() {
    const now = this.ctx.currentTime;
    this.engineGain.gain.setTargetAtTime(0, now, 0.02);
    this.turboGain.gain.setTargetAtTime(0, now, 0.02);
    this.boost = 0;
  }
}

/** Saturation douce (tanh), pour le grain de l'échappement sans écrêtage dur. */
function softClip(drive: number) {
  const n = 2048;
  const curve = new Float32Array(n);
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.tanh(drive * x) / norm;
  }
  return curve;
}
