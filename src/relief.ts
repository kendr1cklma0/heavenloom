import type { ResolvedRelief, SceneRelief, Size } from './types.ts';
import { skyCycle } from './skyCycle.ts';

/** Image layout: R/G surface normal (right/up, .5 = facing the viewer), B height
 * above the ground contact line in scene pixels. 253 is a backdrop that takes light
 * but no cast shadow, 254 distant scenery in the air, 255 open sky. */
export const RELIEF_BACK = 253;
export const RELIEF_FAR = 254;
export const RELIEF_SKY = 255;

/** One cached scene-resolution pass over the painted color. It runs when the
 * minute or a layer changes, never per display frame. */
export const RELIEF_SKSL = `
uniform shader albedo;
uniform shader relief;
uniform float2 size;
uniform float3 toSun;
uniform float4 thrown;
uniform float4 look;
uniform float4 beam;
uniform float spread;
uniform float indoor;
uniform float3 key;
uniform float3 shade;
uniform float3 glow;
uniform float3 air;
float heightAt(float2 p) { return floor(relief.eval(p).b * 255.0 + 0.5); }
float hash(float n) { return fract(sin(n * 127.1) * 43758.547); }
float ripple(float x) {
  float i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash(i), hash(i + 1.0), f);
}
/* Walk from the surface toward the light. "lean" is how far the ray's contact
 * line moves up the ground for each pixel it climbs. */
float blocked(float2 p, float height, float slope, float lean) {
  float hit = 0.0;
  /* A painted wall must not shade itself where its contact line is slanted. */
  float near = height < 1.5 ? -1.5 : 3.0;
  for (int i = 0; i < 72; i++) {
    float t = 1.5 + float(i) * (1.0 + float(i) * 0.012);
    float2 q = floor(p + float2(slope * t, -t * (1.0 + lean))) + 0.5;
    if (q.x < 0.0 || q.y < 0.0 || q.x > size.x) break;
    float h = heightAt(q);
    float behind = h - (height + t);
    /* A few pixels of solid make a full shadow; a tip or a rope only dims. */
    if (h < 252.5 && h > 1.5 && behind > near && behind < thrown.w) hit += 0.1;
    if (hit > 0.99) break;
  }
  return min(hit, 1.0);
}
half4 main(float2 xy) {
  float2 p = floor(xy) + 0.5;
  half4 base = albedo.eval(p);
  if (base.a <= 0.0) return base;
  float4 texel = relief.eval(p);
  float height = floor(texel.b * 255.0 + 0.5);
  bool sky = height > 254.5, far = height > 252.5 && !sky;
  float3 color = float3(base.rgb);

  /* Broad fall-off across the frame: the sun's side is warm, the other cool. */
  float2 toward = beam.xy - p;
  float reach = length(toward);
  float2 direction = toward / max(reach, 0.001);
  float side = clamp(0.5 + 0.5 * dot((p - size * 0.5) / (size * 0.5), direction * float2(1.0, 0.6)), 0.0, 1.0);

  if (!sky) {
    float3 n;
    n.xy = (texel.rg - 0.5) * 2.0;
    n.z = sqrt(max(0.05, 1.0 - dot(n.xy, n.xy)));
    float facing = (dot(n, toSun) - toSun.z) * look.x;
    float shadow = 0.0;
    if (!far && thrown.x > 0.0) {
      float lean = height < 1.5 ? thrown.z : -thrown.y;
      /* A wide sun: the farther the shadow falls, the softer its edge. */
      for (int i = -2; i < 3; i++) {
        float k = float(i);
        shadow += blocked(p, height, look.w * (1.0 + k * 0.11) + k * 0.05, lean) * (3.0 - abs(k)) / 9.0;
      }
    }
    float lit = 1.0 - shadow * thrown.x;
    float warm = clamp(facing, 0.0, 1.0) * lit;
    float cool = clamp(-facing, 0.0, 1.0);
    float3 light = mix(shade, key, clamp(lit * mix(1.0, side, spread), 0.0, 1.0));
    light *= 1.0 + warm * 0.9 - cool * 0.55;
    light += key * warm * 0.12;
    if (far) light = mix(float3(1.0), light, 0.55);
    color *= mix(float3(1.0), light, look.y);
    if (height > 253.5) color = mix(color, air, look.z);
  }

  /* Light in the air: gaps between the painted silhouettes let it through. */
  if (beam.z > 0.0) {
    float open = 0.0, weight = 0.0;
    float span = min(reach, 190.0);
    for (int i = 0; i < 40; i++) {
      float2 q = clamp(p + direction * span * (float(i) + 0.5) / 40.0, float2(0.5), size - 0.5);
      float h = heightAt(q), w = 1.0 - float(i) / 52.0;
      open += w * (h > 254.5 ? 1.0 : (h > 253.5 ? 0.6 : 0.0));
      weight += w;
    }
    open /= weight;
    float angle = atan(toward.y, toward.x);
    float streak = 0.12 + 0.88 * smoothstep(0.25, 0.8, ripple(angle * 26.0 + beam.w) * 0.65 + ripple(angle * 61.0 - beam.w) * 0.35);
    float amount = smoothstep(0.06, 0.75, open) * streak * beam.z * (0.45 + 0.55 * side);
    amount *= sky ? 0.5 : (far ? 0.85 : 0.7);
    /* Dark paint on near objects is a doorway or a room: it stays dark. */
    if (!sky && !far) amount *= mix(smoothstep(0.1, 0.3, dot(float3(base.rgb), float3(0.299, 0.587, 0.114))), 1.0, indoor);
    amount = floor(amount * 28.0 + 0.5) / 28.0;
    color += glow * amount * (1.0 - color);
  }
  return half4(half3(clamp(color, 0.0, 1.0)) * base.a, base.a);
}`;

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const blend = (a: number[], b: number[], t: number) => a.map((value, i) => mix(value, b[i], t));

/** Sun and moon both rise on one side of the painting and set on the other. */
export function reliefLight(relief: SceneRelief, hour: number) {
  const cycle = skyCycle(hour),
    h = cycle.hour,
    daylight = h >= 5.25 && h < 18.75;
  const phase = clamp(daylight ? (h - 5.5) / 13 : ((h < 12 ? h + 24 : h) - 18.5) / 11);
  const rise = relief.rise === 'right' ? 1 : -1;
  const across = rise * Math.cos(phase * Math.PI);
  const altitude = Math.sin(phase * Math.PI);
  // Fade through the handoff, so the direction never jumps while visible.
  const settled = clamp((h < 12 ? 5.25 - h : h - 18.75) / 0.75);
  const strength = daylight ? clamp(cycle.sun / 0.85) : clamp(cycle.moon / 0.65) * 0.55 * settled;
  const low = daylight ? 1 - clamp((altitude - 0.18) / 0.62) : 0.25;
  const elevation = ((16 + 56 * altitude) * Math.PI) / 180;
  // Ground pixels a shadow travels sideways per pixel of height, toward the source.
  const slope = clamp(Math.cos(elevation) / Math.sin(elevation), 0.25, 2.1) * across;
  return { across, altitude, elevation, slope, strength, low, daylight, morning: h < 12 };
}

export function resolveRelief(relief: SceneRelief, hour: number, size: Size): ResolvedRelief {
  const { across, altitude, elevation, slope, strength, low, daylight, morning } = reliefLight(relief, hour);
  // Dawn is pale gold over blue shade; dusk is deep orange over violet.
  const early = morning ? [1.14, 1.07, 0.94] : [1.18, 1.04, 0.88],
    earlyShade = morning ? [0.74, 0.79, 0.91] : [0.78, 0.73, 0.87],
    earlyGlow = morning ? [1, 0.88, 0.62] : [1, 0.66, 0.34],
    earlyAir = morning ? [0.96, 0.86, 0.76] : [0.98, 0.66, 0.5];
  const flat = Math.cos(elevation);
  const key = daylight ? blend([1.08, 1.06, 1.01], early, low) : [1, 1.05, 1.14];
  const shade = daylight ? blend([0.76, 0.8, 0.91], earlyShade, low) : [0.72, 0.78, 0.92];
  const glow = daylight ? blend([1, 0.96, 0.82], earlyGlow, low) : [0.62, 0.76, 1];
  const air = daylight ? blend([0.8, 0.88, 0.94], earlyAir, low) : [0.16, 0.22, 0.38];
  const rays = (relief.rays ?? 0.35) * (daylight ? mix(0.22, 1, low) : 0.4) * strength;
  const uniforms = [
    size.width, size.height,
    across * flat, Math.sin(elevation), 0.45,
    (relief.shadow ?? 0.55) * strength, mix(0.55, 1, low), mix(0.09, 0.2, low), relief.depth ?? 26,
    (relief.surface ?? 0) * mix(1, 1.7, low), strength, (relief.haze ?? 0.08) * (0.5 + 0.5 * low), slope,
    ...(relief.gap
      ? [relief.gap.x + across * 26, relief.gap.y]
      : [size.width * (0.5 + 0.62 * across), size.height * mix(0.3, -0.35, altitude)]),
    rays, relief.seed ?? 0, mix(0.2, 0.5, low), relief.gap ? 1 : 0,
    ...key, ...shade, ...glow, ...air,
  ].map((value) => Math.round(value * 10000) / 10000);
  return { image: relief.image, uniforms, key: relief.image + ':' + uniforms.join(',') };
}
