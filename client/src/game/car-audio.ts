import { GEAR_SHIFTS_KMH, type CarInput, type Telemetry } from "@time-trial/shared/physics";

/**
 * Son de la voiture, entièrement synthétisé avec Web Audio : aucun fichier à charger.
 *
 *  - moteur : trois oscillateurs (fondamentale, octave, sous-octave) saturés puis filtrés ;
 *    le régime monte dans chaque rapport et retombe au passage du suivant ;
 *  - pneus : bruit filtré en bande étroite, selon la glisse (drift, freinage, dérapage) ;
 *  - vent : bruit grave qui monte avec la vitesse, renforcé par le boost ;
 *  - choc : courte bouffée de bruit quand la vitesse chute d'un coup (mur, obstacle).
 *
 * Le son est actif par défaut. Les navigateurs gardent pourtant le contexte audio en
 * pause tant que le joueur n'a pas cliqué ou appuyé sur une touche : on le relance à
 * chaque interaction jusqu'à ce qu'il tourne. Le bouton du HUD coupe le son (mémorisé).
 */

const SOUND_KEY = "time-trial:sound";
const VOLUME_KEY = "time-trial:volume";
/** Haut de chaque rapport (km/h) : le régime y atteint son maximum. */
const GEAR_TOP = [...GEAR_SHIFTS_KMH, 600];
const GEAR_BOTTOM = [0, ...GEAR_SHIFTS_KMH];

function noiseBuffer(ctx: AudioContext, seconds = 2) {
  const buffer = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function distortionCurve(amount: number) {
  const n = 1024;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
  }
  return curve;
}

interface Nodes {
  ctx: AudioContext;
  master: GainNode;
  engineOsc: OscillatorNode[];
  engineFilter: BiquadFilterNode;
  engineGain: GainNode;
  tyreFilter: BiquadFilterNode;
  tyreGain: GainNode;
  windFilter: BiquadFilterNode;
  windGain: GainNode;
  kerbOsc: OscillatorNode;
  kerbGain: GainNode;
  scrapeFilter: BiquadFilterNode;
  scrapeGain: GainNode;
  grassGain: GainNode;
  noise: AudioBuffer;
}

export class CarAudio {
  private nodes: Nodes | null = null;
  private enabled = localStorage.getItem(SOUND_KEY) !== "off";
  private volume = Math.min(1, Math.max(0, Number(localStorage.getItem(VOLUME_KEY) ?? 0.8) || 0));
  private paused = false;
  private rpm = 0.2; // 0 à 1, lissé
  private lastSpeed = 0;
  private lastImpact = 0;
  private wasBoosting = false;
  private airTime = 0;

  constructor() {
    try {
      this.start();
    } catch (err) {
      console.warn("Son indisponible :", err);
    }
    // Relance le contexte à chaque interaction tant que le navigateur le garde en pause.
    const unlock = () => {
      const ctx = this.nodes?.ctx;
      if (!ctx || ctx.state === "running") {
        for (const type of ["pointerdown", "keydown", "touchstart"]) window.removeEventListener(type, unlock, true);
        return;
      }
      void ctx.resume();
    };
    for (const type of ["pointerdown", "keydown", "touchstart"]) window.addEventListener(type, unlock, true);
  }

  get isEnabled() {
    return this.enabled;
  }

  get currentVolume() {
    return this.volume;
  }

  /** Active ou coupe le son (mémorisé). */
  setEnabled(on: boolean) {
    this.enabled = on;
    localStorage.setItem(SOUND_KEY, on ? "on" : "off");
    if (on) void this.nodes?.ctx.resume();
    this.applyLevel();
  }

  /** Volume général, 0 à 1 (mémorisé). */
  setVolume(volume: number) {
    this.volume = Math.min(1, Math.max(0, volume));
    localStorage.setItem(VOLUME_KEY, String(this.volume));
    this.applyLevel();
  }

  /** Silence pendant la pause (menu ouvert), sans toucher au choix du joueur. */
  setPaused(paused: boolean) {
    this.paused = paused;
    this.applyLevel();
  }

  private level() {
    return this.enabled && !this.paused ? this.volume : 0;
  }

  private applyLevel() {
    if (!this.nodes) return;
    const { ctx, master } = this.nodes;
    master.gain.setTargetAtTime(this.level(), ctx.currentTime, 0.05);
  }

  private start() {
    const ctx = new AudioContext();
    const master = ctx.createGain();
    master.gain.value = this.level();
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp).connect(ctx.destination);

    // Moteur
    const engineGain = ctx.createGain();
    engineGain.gain.value = 0;
    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = "lowpass";
    engineFilter.Q.value = 2;
    const shaper = ctx.createWaveShaper();
    shaper.curve = distortionCurve(6);
    shaper.oversample = "2x";
    const mix = ctx.createGain();
    mix.gain.value = 0.35;
    const engineOsc = (
      [
        ["sawtooth", 1, 0.6],
        ["square", 2, 0.25],
        ["sawtooth", 0.5, 0.5],
      ] as const
    ).map(([type, , level]) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      const g = ctx.createGain();
      g.gain.value = level;
      osc.connect(g).connect(mix);
      osc.start();
      return osc;
    });
    mix.connect(shaper).connect(engineFilter).connect(engineGain).connect(master);

    const noise = noiseBuffer(ctx);
    const loopNoise = () => {
      const src = ctx.createBufferSource();
      src.buffer = noise;
      src.loop = true;
      src.start();
      return src;
    };

    // Pneus
    const tyreFilter = ctx.createBiquadFilter();
    tyreFilter.type = "bandpass";
    tyreFilter.frequency.value = 1800;
    tyreFilter.Q.value = 6;
    const tyreGain = ctx.createGain();
    tyreGain.gain.value = 0;
    loopNoise().connect(tyreFilter).connect(tyreGain).connect(master);

    // Vent
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "lowpass";
    windFilter.frequency.value = 400;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    loopNoise().connect(windFilter).connect(windGain).connect(master);

    // Vibreur : grondement grave, au rythme des blocs rouges et crème qui défilent
    const kerbOsc = ctx.createOscillator();
    kerbOsc.type = "square";
    kerbOsc.frequency.value = 20;
    const kerbFilter = ctx.createBiquadFilter();
    kerbFilter.type = "lowpass";
    kerbFilter.frequency.value = 220;
    const kerbGain = ctx.createGain();
    kerbGain.gain.value = 0;
    kerbOsc.connect(kerbFilter).connect(kerbGain).connect(master);
    kerbOsc.start();

    // Frottement contre une bordure : bruit aigu et métallique (deux bandes résonantes)
    const scrapeFilter = ctx.createBiquadFilter();
    scrapeFilter.type = "bandpass";
    scrapeFilter.frequency.value = 3200;
    scrapeFilter.Q.value = 4;
    const scrapeRing = ctx.createBiquadFilter();
    scrapeRing.type = "peaking";
    scrapeRing.frequency.value = 5200;
    scrapeRing.Q.value = 12;
    scrapeRing.gain.value = 12;
    const scrapeGain = ctx.createGain();
    scrapeGain.gain.value = 0;
    loopNoise().connect(scrapeFilter).connect(scrapeRing).connect(scrapeGain).connect(master);

    // Herbe : grondement sourd, plus fort avec la vitesse
    const grassFilter = ctx.createBiquadFilter();
    grassFilter.type = "lowpass";
    grassFilter.frequency.value = 260;
    const grassGain = ctx.createGain();
    grassGain.gain.value = 0;
    loopNoise().connect(grassFilter).connect(grassGain).connect(master);

    this.nodes = {
      ctx,
      master,
      engineOsc,
      engineFilter,
      engineGain,
      tyreFilter,
      tyreGain,
      windFilter,
      windGain,
      kerbOsc,
      kerbGain,
      scrapeFilter,
      scrapeGain,
      grassGain,
      noise,
    };
  }

  /** Une fois par image, avec l'état de la voiture et la commande du joueur. */
  update(tel: Telemetry, input: CarInput, dt: number) {
    const n = this.nodes;
    if (!n) return;
    const now = n.ctx.currentTime;
    const kmh = tel.speedKmh;

    // Régime : position de la vitesse dans le rapport engagé, plus un peu de gaz à l'arrêt
    const g = Math.min(Math.max(tel.gear, 1), GEAR_TOP.length) - 1;
    const inGear = (kmh - GEAR_BOTTOM[g]) / (GEAR_TOP[g] - GEAR_BOTTOM[g]);
    const floor = g === 0 ? 0.12 : 0.45; // après un passage, le régime retombe à ~45 %
    let target = floor + (1 - floor) * Math.min(1, Math.max(0, inGear));
    if (kmh < 5 && input.throttle > 0) target = Math.max(target, 0.35); // ça rugit au départ
    this.rpm += (target - this.rpm) * (1 - Math.exp(-14 * dt));

    const freq = 55 + this.rpm * 330;
    n.engineOsc[0].frequency.setTargetAtTime(freq, now, 0.02);
    n.engineOsc[1].frequency.setTargetAtTime(freq * 2.005, now, 0.02);
    n.engineOsc[2].frequency.setTargetAtTime(freq * 0.5, now, 0.02);
    const onThrottle = input.throttle > 0 || tel.boost > 0;
    n.engineFilter.frequency.setTargetAtTime((onThrottle ? 900 : 450) + this.rpm * (onThrottle ? 3200 : 1200), now, 0.05);
    n.engineGain.gain.setTargetAtTime(onThrottle ? 0.32 : 0.16, now, 0.08);

    // Pneus : drift, freinage appuyé, dérapage
    const slip = Math.abs(tel.slipDeg);
    let screech = 0;
    if (tel.drifting) screech = 0.5 + 0.5 * Math.min(1, slip / 35);
    else if (kmh > 25 && slip > 6 && slip < 170) screech = Math.min(1, slip / 25);
    if (input.brake > 0 && input.throttle === 0 && kmh > 30 && slip < 90) screech = Math.max(screech, 0.45);
    n.tyreGain.gain.setTargetAtTime(screech * 0.22, now, 0.04);
    n.tyreFilter.frequency.setTargetAtTime(1400 + 900 * Math.min(1, kmh / 300) + 300 * Math.sin(now * 23), now, 0.03);

    // Vibreur : plus de roues dessus, plus fort ; la fréquence suit la vitesse
    const onKerb = kmh > 10 ? tel.kerbWheels / 4 : 0;
    n.kerbGain.gain.setTargetAtTime(onKerb * 0.35, now, 0.03);
    n.kerbOsc.frequency.setTargetAtTime(Math.max(8, kmh / 3.6 / 1.5), now, 0.05);

    // Frottement contre une bordure
    const scraping = tel.scrapePoint && kmh > 20 ? Math.min(1, kmh / 250) : 0;
    n.scrapeGain.gain.setTargetAtTime(scraping * 0.3, now, scraping > 0 ? 0.02 : 0.08);
    n.scrapeFilter.frequency.setTargetAtTime(2400 + kmh * 6 + 400 * Math.sin(now * 37), now, 0.03);

    // Herbe
    const grass = kmh > 5 ? (tel.grassWheels / 4) * Math.min(1, 0.3 + kmh / 200) : 0;
    n.grassGain.gain.setTargetAtTime(grass * 0.45, now, 0.06);

    // Boost : souffle qui monte au moment où il s'enclenche
    if (tel.boost > 0 && !this.wasBoosting) this.whoosh();
    this.wasBoosting = tel.boost > 0;

    // Réception d'un saut : choc sourd, plus fort après un long vol
    if (tel.airborne) this.airTime += dt;
    else {
      if (this.airTime > 0.25) this.impact(Math.min(1, this.airTime / 1.5) * 0.7);
      this.airTime = 0;
    }

    // Vent
    const wind = Math.min(1, kmh / 450);
    n.windGain.gain.setTargetAtTime(wind * wind * 0.3 + (tel.boost > 0 ? 0.08 : 0), now, 0.1);
    n.windFilter.frequency.setTargetAtTime(300 + wind * 1500 + (tel.boost > 0 ? 600 : 0), now, 0.1);

    // Choc : la vitesse chute bien plus vite qu'au freinage
    const drop = (this.lastSpeed - kmh) / Math.max(dt, 1e-3); // km/h par seconde
    if (drop > 350 && this.lastSpeed > 30 && now - this.lastImpact > 0.25) {
      this.impact(Math.min(1, drop / 1500));
      this.lastImpact = now;
    }
    this.lastSpeed = kmh;
  }

  /** Remise à zéro (retry) : pas de choc parce que la vitesse retombe à 0. */
  reset() {
    this.wasBoosting = false;
    this.airTime = 0;
    this.lastSpeed = 0;
    this.rpm = 0.2;
  }

  /** Souffle du boost : bruit dont le filtre monte vers l'aigu en une demi-seconde. */
  private whoosh() {
    const n = this.nodes!;
    const t = n.ctx.currentTime;
    const src = n.ctx.createBufferSource();
    src.buffer = n.noise;
    const filter = n.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = 1.5;
    filter.frequency.setValueAtTime(300, t);
    filter.frequency.exponentialRampToValueAtTime(3500, t + 0.45);
    const gain = n.ctx.createGain();
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.exponentialRampToValueAtTime(0.35, t + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
    src.connect(filter).connect(gain).connect(n.master);
    src.start(t, Math.random());
    src.stop(t + 0.65);
  }

  private impact(strength: number) {
    const n = this.nodes!;
    const t = n.ctx.currentTime;
    const src = n.ctx.createBufferSource();
    src.buffer = n.noise;
    const filter = n.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 500;
    const gain = n.ctx.createGain();
    gain.gain.setValueAtTime(0.6 * strength + 0.15, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    src.connect(filter).connect(gain).connect(n.master);
    src.start(t, Math.random());
    src.stop(t + 0.4);
  }
}
