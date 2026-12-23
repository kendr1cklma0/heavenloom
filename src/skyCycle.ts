import type { SceneLight } from './types.ts';
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mixColor = (a: string, b: string, t: number) =>
  '#' +
  [1, 3, 5]
    .map((i) =>
      Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
/** Painted skies and three-color ambient share these anchors. Dawn reuses dusk.
 * The night/day handoffs bracket the existing sun/moon rise/set windows. */
export function skyWeights(hour: number): { day: number; dusk: number; night: number } {
  const h = ((hour % 24) + 24) % 24;
  if (h < 4.5 || h >= 19.5) return { day: 0, dusk: 0, night: 1 };
  if (h < 6) {
    const t = smooth(4.5, 6, h);
    return { day: 0, dusk: t, night: 1 - t };
  }
  if (h < 7.5) {
    const t = smooth(6, 7.5, h);
    return { day: t, dusk: 1 - t, night: 0 };
  }
  if (h < 16.5) return { day: 1, dusk: 0, night: 0 };
  if (h < 18) {
    const t = smooth(16.5, 18, h);
    return { day: 1 - t, dusk: t, night: 0 };
  }
  const t = smooth(18, 19.5, h);
  return { day: 0, dusk: 1 - t, night: t };
}
/** Shared art-directed schedule. Legacy scenes retain directionalAt exactly. */
export function skyCycle(hour: number) {
  const h = ((hour % 24) + 24) % 24,
    night = h < 12 ? h + 24 : h;
  const altitude = Math.max(0, Math.sin(((h - 6) * Math.PI) / 12));
  const sun = smooth(5.5, 6.5, h) * (1 - smooth(17.5, 18.5, h)) * (0.85 + 0.15 * altitude);
  const moon =
    smooth(18.5, 19.5, night) *
    (1 - smooth(28.5, 29.5, night)) *
    (0.65 + 0.35 * Math.max(0, Math.sin(((night - 18) * Math.PI) / 12)));
  const transition = Math.max(
    smooth(4.5, 5.25, h) * (1 - smooth(6.5, 7, h)),
    smooth(17, 17.5, h) * (1 - smooth(19.5, 20, h)),
  );
  const twilight = 0.25 * transition * (1 - Math.max(sun, moon));
  const warmth = smooth(3.5, 5.5, Math.abs(h - 12));
  return { hour: h, sun, moon, twilight, warmth };
}
export function artDirectionalAt(light: SceneLight, hour: number) {
  const state = skyCycle(hour),
    sun = light.cycle === 'sun',
    weight = sun ? state.sun : state.moon + state.twilight;
  const phase = sun ? state.hour - 12 : (state.hour < 12 ? state.hour + 24 : state.hour) - 24;
  return {
    angle: (light.angle ?? 270) + 42 * Math.sin((phase * Math.PI) / 12),
    elevation: Math.max(8, (light.elevation ?? 45) * Math.max(0.15, Math.cos((phase * Math.PI) / 12))),
    intensity: light.intensity * weight,
    color: sun ? mixColor(light.color, '#ff9a4a', state.warmth) : light.color,
  };
}
/** Separate time interpolation from radiance: a fading sun must not whip the
 * projection toward the moon as its last intensity approaches zero. */
export function skyDirection(hour: number, sunAngle: number, moonAngle: number) {
  const h = skyCycle(hour).hour;
  if (h >= 4.5 && h <= 6.5) {
    const t = smooth(4.5, 6.5, h);
    return moonAngle * (1 - t) + sunAngle * t;
  }
  if (h >= 17.5 && h <= 19.5) {
    const t = smooth(17.5, 19.5, h);
    return sunAngle * (1 - t) + moonAngle * t;
  }
  return h > 6.5 && h < 17.5 ? sunAngle : moonAngle;
}
/** Sky and light share the same warmth/transition weights, rather than two
 * unrelated dawn/dusk curves in JS and the fragment shader. */
export function skyPalette(hour: number) {
  const s = skyCycle(hour),
    day = clamp(s.sun / 0.85),
    warm = s.warmth;
  const blue = [0.3, 0.55, 0.96],
    night = [0.018, 0.035, 0.11],
    orange = [1, 0.604, 0.29];
  const color = blue.map((channel, i) => {
    const daylight = channel * (1 - warm) + orange[i] * warm;
    return night[i] * (1 - day) + daylight * day;
  });
  return { color, stars: (1 - day) * clamp(s.moon + s.twilight) };
}
/** Optional three-color interior palette. Long day/night plateaus keep value
 * stable; smooth dusk anchors change hue without the legacy noon sine lift. */
export function skyAmbient(
  palette: {
    day: { color: string; intensity: number };
    dusk?: { color: string; intensity: number };
    night: { color: string; intensity: number };
  },
  hour: number,
) {
  const weights = skyWeights(hour),
    dusk = palette.dusk ?? palette.day;
  const values = [
    [palette.day, weights.day],
    [dusk, weights.dusk],
    [palette.night, weights.night],
  ] as const;
  const color =
    '#' +
    [1, 3, 5]
      .map((i) =>
        Math.round(
          values.reduce(
            (sum, [value, weight]) => sum + parseInt(value.color.slice(i, i + 2), 16) * weight,
            0,
          ),
        )
          .toString(16)
          .padStart(2, '0'),
      )
      .join('');
  return { color, intensity: values.reduce((sum, [value, weight]) => sum + value.intensity * weight, 0) };
}
