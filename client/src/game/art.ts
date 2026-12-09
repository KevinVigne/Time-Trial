/**
 * Direction artistique « Heure dorée » : couleurs et lumière du jeu.
 *
 * Source unique des valeurs de la planche de DA (canevas « Time Trial — Direction
 * artistique »). Règle de fond : le décor est chaud et doux, les couleurs saturées
 * sont réservées à la voiture et aux éléments de jeu.
 *
 * Rien ici ne touche à la physique : changer une couleur ne change pas l'empreinte
 * des règles, et le classement est conservé.
 */

/** Décor : chaud, désaturé, jamais de bleu ni de turquoise. */
export const DECOR = {
  skyZenith: 0x7ea6d9,
  skyLilac: 0xc7b6cc,
  skyHorizon: 0xf7c99a,
  haze: 0xebc6a2, // brume = horizon proche
  sunDisc: 0xfff1c8,
  sunGlow: 0xffe7b0,
  grass: 0x7e9b45,
  grassShade: 0x6f8c3e,
  grassHill: 0x8fa552,
  grassGold: 0xa9b061,
  rock: 0xc08a5b,
  tree: 0x3e6b45,
  treeLight: 0x4f7a4c,
  leafy: 0x6e8c3a,
  trunk: 0x6b4a33,
  mountainFar: 0xa7aec4,
  mountainNear: 0xc3b2ac,
  concrete: 0xe5d9c6,
  concreteFoot: 0xb9ac97,
  /**
   * Couleur de MATÉRIAU de la route. La planche vise un asphalte perçu #3B3A40 ; éclairé
   * puis passé au tone mapping, un matériau de cette teinte sort presque noir, d'où une
   * valeur plus claire ici.
   */
  asphalt: 0x6a6872,
  /** Terre battue des chemins cachés : se fond dans l'herbe sèche. */
  dirt: 0x9a7b55,
  paint: 0xf3eee5,
} as const;

/** Jeu : saturé, ce qu'on doit voir à pleine vitesse. */
export const GAME = {
  pilotBlue: 0x2448d8,
  signalYellow: 0xffc93c,
  bodyWhite: 0xf7f5f0,
  ink: 0x17181c,
  graphite: 0x2a2c33,
  metal: 0x8a8f99,
  checkpoint: 0x19c6c0,
  checkpointPassed: 0xf3eee5,
  kerbRed: 0xd8452e,
  kerbCream: 0xf3eee5,
  checkerDark: 0x1e1e22,
  ghost: 0xeaf6ff,
} as const;

/** Lumière (planche « Lumière et atmosphère »). */
export const LIGHT = {
  exposure: 1.1,
  sunColor: 0xffd7a1,
  sunIntensity: 2.4,
  /** Hauteur du soleil au-dessus de l'horizon, en degrés. */
  sunElevationDeg: 22,
  /**
   * Angle avec la ligne droite de départ, en degrés (soleil à droite). Le circuit a quatre
   * lignes droites à angle droit : à 135°, le soleil est à au moins 45° de chacune, jamais
   * face à la caméra. (À 100°, il arrivait à 10° en face sur la ligne droite du retour.)
   */
  sunAzimuthDeg: 135,
  hemiSky: 0x9ec2ee,
  hemiGround: 0x6e5b3f,
  hemiIntensity: 1.35,
  fogNear: 160,
  fogFar: 950,
  /** Intensité émissive des signaux (boosts, checkpoints) : vifs même à l'ombre. */
  signalGlow: 0.35,
} as const;
