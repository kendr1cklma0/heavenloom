import type { SceneLight } from './types.ts';

export interface LightPreset {
  id: string;
  name: string;
  group: string;
  description: string;
  target: 'all' | 'layer';
  settings: Pick<
    SceneLight,
    | 'color'
    | 'intensity'
    | 'radius'
    | 'softness'
    | 'flicker'
    | 'effect'
    | 'type'
    | 'angle'
    | 'elevation'
    | 'shafts'
    | 'cycle'
    | 'shadows'
    | 'side'
    | 'time'
    | 'sky'
    | 'obeyDarkness'
  >;
}
/** Saved as ordinary light settings, so playback does not need preset lookup. */
export const LIGHT_PRESETS: readonly LightPreset[] = [
  {
    id: 'sunlight',
    name: 'Sunlight',
    group: 'Sky',
    target: 'all',
    description: 'Sun across the scene; follows the daytime arc.',
    settings: {
      type: 'directional',
      color: '#ffe5b4',
      intensity: 0.8,
      angle: 270,
      elevation: 40,
      softness: 0.55,
      shafts: 0.15,
      cycle: 'sun',
      shadows: true,
    },
  },
  {
    id: 'moon',
    name: 'Moonlight',
    group: 'Sky',
    target: 'all',
    description: 'Cool moonlight across the scene; follows the nighttime arc.',
    settings: {
      type: 'directional',
      color: '#abc8ff',
      intensity: 0.3,
      angle: 270,
      elevation: 45,
      softness: 0.65,
      shafts: 0.08,
      cycle: 'moon',
      shadows: true,
    },
  },
  {
    id: 'lantern',
    name: 'Lantern',
    group: 'Lamps and fire',
    target: 'all',
    description: 'A warm golden glow with gentle flicker.',
    settings: {
      type: 'point',
      time: 'always',
      color: '#ffc16e',
      intensity: 1.3,
      radius: 80,
      softness: 0.65,
      flicker: 0.08,
      effect: { shape: 'point', speed: 1 },
    },
  },
  {
    id: 'candle',
    name: 'Candle',
    group: 'Lamps and fire',
    target: 'all',
    description: 'A small pool of softly flickering light.',
    settings: {
      type: 'point',
      time: 'always',
      color: '#ffd39a',
      intensity: 1.15,
      radius: 38,
      softness: 0.8,
      flicker: 0.2,
      effect: { shape: 'point', speed: 1 },
    },
  },
  {
    id: 'torch',
    name: 'Torch',
    group: 'Lamps and fire',
    target: 'all',
    description: 'Strong orange light with lively flicker.',
    settings: {
      type: 'point',
      time: 'always',
      color: '#ff9e46',
      intensity: 1.7,
      radius: 100,
      softness: 0.5,
      flicker: 0.35,
      effect: { shape: 'point', aspect: 0.85, speed: 1.3 },
    },
  },
  {
    id: 'campfire',
    name: 'Campfire',
    group: 'Lamps and fire',
    target: 'all',
    description: 'A broad fire glow close to the ground.',
    settings: {
      type: 'point',
      time: 'always',
      color: '#ff8942',
      intensity: 1.8,
      radius: 130,
      softness: 0.65,
      flicker: 0.28,
      effect: { shape: 'point', angle: 90, aspect: 1.4, speed: 1 },
    },
  },
  {
    id: 'firefly',
    name: 'Firefly',
    group: 'Nature',
    target: 'all',
    description: 'A small green glow that drifts and pulses.',
    settings: {
      type: 'point',
      time: 'night',
      color: '#d6ff85',
      intensity: 1.7,
      radius: 18,
      softness: 0.8,
      flicker: 0,
      effect: { shape: 'point', speed: 1.2, pulse: 1, drift: 7 },
    },
  },
  {
    id: 'moonlight',
    name: 'Moon beam',
    group: 'Nature',
    target: 'all',
    description: 'A broad angled beam of cool blue light.',
    settings: {
      type: 'point',
      sky: true,
      time: 'night',
      color: '#bed4ff',
      intensity: 0.7,
      radius: 300,
      softness: 0.9,
      flicker: 0,
      effect: { shape: 'beam', angle: 65, spread: 150, speed: 0 },
    },
  },
  {
    id: 'moon-water',
    name: 'Moon reflection',
    group: 'Water',
    target: 'layer',
    description: 'Place at the top of a reflection on a water layer; ripples extend downward.',
    settings: {
      type: 'point',
      time: 'night',
      color: '#c3ddff',
      intensity: 1.6,
      radius: 110,
      softness: 0.8,
      flicker: 0,
      effect: { shape: 'water', angle: 90, aspect: 0.45, patternScale: 5, speed: 0.6 },
    },
  },
  {
    id: 'sun-water',
    name: 'Sun reflection',
    group: 'Water',
    target: 'layer',
    description: 'A broad golden reflection that sparkles with the waves.',
    settings: {
      type: 'point',
      time: 'day',
      color: '#ffe0a0',
      intensity: 2.1,
      radius: 150,
      softness: 0.7,
      flicker: 0,
      effect: { shape: 'water', angle: 90, aspect: 0.65, patternScale: 4, speed: 1 },
    },
  },
  {
    id: 'sunbeam',
    name: 'Sunbeam',
    group: 'Light beams',
    target: 'all',
    description: 'A warm directional beam with adjustable angle and spread.',
    settings: {
      type: 'point',
      sky: true,
      time: 'day',
      color: '#ffe5b4',
      intensity: 1.1,
      radius: 230,
      softness: 0.85,
      flicker: 0,
      effect: { shape: 'beam', angle: 55, spread: 28, speed: 0 },
    },
  },
  {
    id: 'foliage',
    name: 'Dappled sunlight',
    group: 'Light beams',
    target: 'layer',
    description: 'An angled beam with moving patches of light suggesting a leafy canopy.',
    settings: {
      type: 'point',
      sky: true,
      time: 'day',
      color: '#fff1bc',
      intensity: 1.8,
      radius: 200,
      softness: 0.9,
      flicker: 0,
      effect: { shape: 'foliage', angle: 55, spread: 55, patternScale: 9, speed: 0.35 },
    },
  },
  {
    id: 'window',
    name: 'Window light',
    group: 'Light beams',
    target: 'layer',
    description: 'A soft beam on the selected floor or wall layer.',
    settings: {
      type: 'point',
      sky: true,
      time: 'day',
      color: '#fff0d4',
      intensity: 1.2,
      radius: 170,
      softness: 0.8,
      flicker: 0,
      effect: { shape: 'beam', angle: 40, spread: 45, aspect: 0.75, speed: 0 },
    },
  },
  {
    id: 'caustics',
    name: 'Underwater caustics',
    group: 'Water',
    target: 'layer',
    description: 'A network of light patterns moving with waves on the receiving layer.',
    settings: {
      type: 'point',
      time: 'always',
      color: '#89f5ed',
      intensity: 1.5,
      radius: 130,
      softness: 0.9,
      flicker: 0,
      effect: { shape: 'caustics', patternScale: 7, speed: 0.8 },
    },
  },
  {
    id: 'magic',
    name: 'Magic glow',
    group: 'Effects',
    target: 'all',
    description: 'A slow blue-violet pulse for magical objects or effects.',
    settings: {
      type: 'point',
      time: 'always',
      color: '#ba9dff',
      intensity: 1.4,
      radius: 75,
      softness: 0.9,
      flicker: 0,
      effect: { shape: 'point', speed: 0.65, pulse: 0.6 },
    },
  },
  {
    id: 'neon',
    name: 'Neon',
    group: 'Effects',
    target: 'layer',
    description: 'A steady colored glow; adjust color and aspect for a sign.',
    settings: {
      type: 'point',
      time: 'always',
      color: '#ff76c8',
      intensity: 1.3,
      radius: 65,
      softness: 0.8,
      flicker: 0,
      effect: { shape: 'point', aspect: 0.4, speed: 0 },
    },
  },
];
export function lightPreset(id: string): LightPreset {
  const preset = LIGHT_PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(`Unknown light preset “${id}”.`);
  return preset;
}
