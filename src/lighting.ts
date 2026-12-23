import type { ResolvedFrame, ScenePost } from './types.ts';
import { skyWeights } from './skyCycle.ts';

export const LIGHT_LIMIT = 16;
/** B is an 8-bit owner ID: 0 means empty; 1..255 index visible z-ordered draws. */
export const INSTANCE_LIMIT = 255;
/** Sixteen exact 16-bit float words encode a light's receiving owner IDs. */
export const AFFECTS_LIMIT = INSTANCE_LIMIT;

/** Scene-resolution sprite copy. Both backends use this exact crop/flip path.
 * Mask R is caster coverage. G is emission alpha,
 * B is owner / 255. A is binary coverage (source alpha > 0); this deliberately
 * replaces the owner at translucent edges instead of blending two owner IDs.
 * The albedo buffer separately retains the real composited coverage/alpha.
 */
export const SCENE_SKSL = `
uniform shader source;
uniform shader emission;
uniform float2 origin;
uniform float2 extent;
uniform float4 crop;
uniform float flipped;
uniform float emissive;
uniform float owner;
uniform float caster;
uniform float opacity;
uniform float coverage;
uniform float pass;
half4 main(float2 xy) {
  float2 pixel = floor((xy - origin) * crop.zw / extent);
  if (flipped > 0.5) pixel.x = crop.z - 1.0 - pixel.x;
  float2 uv = crop.xy + clamp(pixel, float2(0.0), crop.zw - 1.0) + 0.5;
  half4 base = source.eval(uv);
  if (pass < 0.5) return base * opacity;
  if (base.a <= 0.0 || coverage <= 0.0) return half4(0.0);
  return half4(caster * coverage, emissive * emission.eval(uv).a * coverage, owner / 255.0, 1.0);
}`;

/** A single display-resolution pass, independent of the source sprite grid. */
export const LIGHTING_SKSL = `
uniform shader albedo;
uniform shader mask;
uniform shader shadowMap;
uniform float2 sceneSize;
uniform float displayScale;
uniform float3 ambient;
uniform float4 post;
uniform float lightCount;
uniform float identity;
uniform float4 lights[16];
uniform float4 colors[16];
uniform float4 shapes[16];
uniform float4 patterns[16];
uniform float4 targets0[16];
uniform float4 targets1[16];
uniform float4 targets2[16];
uniform float4 targets3[16];
uniform float4 directions[16];
uniform float4 shadowOptions[16];
uniform float rimAmount;

half4 main(float2 xy) {
  float2 p = xy / displayScale;
  float2 uv = floor(p) + 0.5;
  half4 base = albedo.eval(uv);
  if (identity > 0.5) return base;
  half4 m = mask.eval(uv);
  // Owner zero with coverage marks painted/unlit layers; empty space has A=0.
  if (m.a > 0.5 && m.b == 0.0) return base;
  float ownerIndex = floor(float(m.b) * 255.0 + 0.5) - 1.0;
  float group = floor(max(ownerIndex, 0.0) / 16.0);
  // exp2 preserves exact integer powers; generic pow can round enough on
  // Skia's CPU raster pipeline to lose the top bit of a full 65535 word.
  float divisor = exp2(mod(max(ownerIndex, 0.0), 16.0));
  float3 illumination = ambient;
  float3 halo = float3(0.0);
  for (int i = 0; i < 16; i++) {
    if (float(i) >= lightCount) break;
    if (lights[i].w <= 0.0) continue;
    // Strict SkSL has no bitwise operators. All words are exact float32.
    float word = targets0[i].x;
    if (group > 14.5) word = targets3[i].w;
    else if (group > 13.5) word = targets3[i].z;
    else if (group > 12.5) word = targets3[i].y;
    else if (group > 11.5) word = targets3[i].x;
    else if (group > 10.5) word = targets2[i].w;
    else if (group > 9.5) word = targets2[i].z;
    else if (group > 8.5) word = targets2[i].y;
    else if (group > 7.5) word = targets2[i].x;
    else if (group > 6.5) word = targets1[i].w;
    else if (group > 5.5) word = targets1[i].z;
    else if (group > 4.5) word = targets1[i].y;
    else if (group > 3.5) word = targets1[i].x;
    else if (group > 2.5) word = targets0[i].w;
    else if (group > 1.5) word = targets0[i].z;
    else if (group > 0.5) word = targets0[i].y;
    float receives = ownerIndex < 0.0 ? 0.0 : mod(floor(word / divisor), 2.0);
    float radius = max(lights[i].z, 0.001);
    float2 delta = p - lights[i].xy;
    float directional = directions[i].z;
    float dist = 0.0;
    float falloff = 1.0;
    // Uniform branches: directional/opening lights never use point falloff;
    // plain circular points do not rotate, stretch or evaluate patterns.
    if (directional < 0.5) {
      dist = length(delta);
      if (patterns[i].z > 0.5) {
        falloff = pow(max(0.0, 1.0 - dist / radius), mix(0.8, 2.2, colors[i].a));
      } else {
    float2 direction = float2(cos(shapes[i].y), sin(shapes[i].y));
    float along = dot(delta, direction);
    float across = dot(delta, float2(-direction.y, direction.x));
    float aspect = max(0.05, shapes[i].w);
    float distanceToLight = length(float2(along, across / aspect)) / radius;
    falloff = pow(max(0.0, 1.0 - distanceToLight), mix(0.8, 2.2, colors[i].a));
    float kind = shapes[i].x;
    float patternSize = max(1.0, patterns[i].x);
    float time = patterns[i].y;
    if (kind > 0.5 && kind < 2.5) {
      float alignment = dist < 0.001 ? 1.0 : along / dist;
      float edge = shapes[i].z;
      falloff *= smoothstep(edge, min(1.0, edge + 0.12), alignment);
      if (kind > 1.5) {
        float leaves = sin(across / patternSize * 2.9 + sin(along / patternSize + time) * 1.7)
          * sin(along / patternSize * 1.9 - time * 0.35);
        falloff *= 0.12 + 0.88 * smoothstep(-0.2, 0.55, leaves);
      }
    } else if (kind > 2.5 && kind < 3.5) {
      float depth = clamp(along / radius, 0.0, 1.0);
      float width = radius * aspect * (0.15 + 0.85 * depth);
      float envelope = max(0.0, 1.0 - abs(across) / max(1.0, width)) * (1.0 - depth);
      float ripple = sin(along / patternSize * 6.283 + time * 2.0 + sin(across / patternSize + time) * 0.7);
      falloff = step(0.0, along) * envelope * smoothstep(0.05, 0.85, ripple);
    } else if (kind > 3.5) {
      float wave = sin(along / patternSize * 2.3 + time) + sin(across / patternSize * 2.7 - time * 0.8);
      falloff *= 0.15 + 0.85 * pow(max(0.0, 1.0 - abs(wave)), 4.0);
    }
      }
    }
    float visibility = 1.0;
    float shaftVisibility = 1.0;
    float channel = shadowOptions[i].x;
    if (channel >= 0.0) {
      // Keep owner-excluded caster pixels at their exact texel centers.
      // Ground/backdrop receivers retain smooth display-size filtering.
      half4 visibilitySample = shadowMap.eval(m.r > 0.5 ? uv : p);
      float3 vis = float3(visibilitySample.rgb) / max(float(visibilitySample.a), 0.001);
      visibility = channel < 0.5 ? vis.r : channel < 1.5 ? vis.g : channel < 2.5 ? vis.b : float(visibilitySample.a);
    }
    shaftVisibility = visibility;
    if (shadowOptions[i].w < 0.5) visibility = 1.0;
    float2 toward = directional > 0.5 ? directions[i].xy : (lights[i].xy - uv) / max(length(lights[i].xy - uv), 0.001);
    float body = m.r > 0.5 && shadowOptions[i].z > 0.5 && shadowOptions[i].y > 0.5 ? 0.35 : 1.0;
    float rim = 0.0;
    if (m.r > 0.5 && shadowOptions[i].z > 0.5 && receives > 0.0 && rimAmount > 0.0) {
      half4 neighbor = mask.eval(floor(uv + toward * 1.6) + 0.5);
      rim = abs(float(neighbor.b) - float(m.b)) > 0.001 ? rimAmount * (shadowOptions[i].y > 0.5 ? 1.5 : 0.25) : 0.0;
    }
    illumination += colors[i].rgb * lights[i].w * falloff * receives * (visibility * body + rim);
    if (directional > 0.5) {
      // Reuse cached occlusion for shafts: no display-resolution raymarch.
      halo += colors[i].rgb * lights[i].w * directions[i].w * post.y * 0.12 * shaftVisibility * max(receives, 1.0 - float(m.a));
      continue;
    }
    float sg = max(radius * 0.11, 4.0);
    // Empty space receives halos; covered excluded instances do not.
    halo += colors[i].rgb * lights[i].w * 0.2 * post.y
      * exp(-dist * dist / (2.0 * sg * sg)) * max(receives, 1.0 - float(m.a));
  }
  float3 col = float3(base.rgb) * illumination;
  col = max(col, float3(base.rgb) * float(m.g));
  col += float3(base.rgb) * float(m.g) * 0.5;
  col = (col + halo) * post.z;
  float2 c = p / sceneSize - 0.5;
  col *= 1.0 - post.x * smoothstep(0.35, 0.85, length(c * float2(1.0, 0.8)));
  float haloAlpha = clamp(max(halo.r, max(halo.g, halo.b)) * post.z, 0.0, 1.0);
  float alpha = float(base.a) + haloAlpha * (1.0 - float(base.a));
  // Tone-map straight color, then repremultiply: translucent sprite edges
  // have the same shoulder as their fully covered source pixels.
  float3 straight = col / max(alpha, 0.00001);
  float3 k = max(straight - 0.8, float3(0.0));
  col = (min(straight, float3(0.8)) + k / (1.0 + 5.0 * k)) * alpha;
  // Neither shoulder nor post processing may dim self-lit source pixels.
  col = max(col, float3(base.rgb) * float(m.g));
  return half4(min(col, float3(alpha)), alpha);
}`;

export function rgb(color: string): [number, number, number] {
  const value = Number.parseInt(color.slice(1), 16);
  return [Math.floor(value / 65536) / 255, (Math.floor(value / 256) % 256) / 255, (value % 256) / 255];
}

function checkedFloats(values: number[]): number[] {
  'worklet';
  if (values.some((value) => !Number.isFinite(Math.fround(value)))) {
    throw new Error('Heavenloom: lighting data or coordinates exceed Skia Float32 limits.');
  }
  return values;
}

export function scenePassLayout(frame: ResolvedFrame) {
  'worklet';
  if (frame.draws.length > INSTANCE_LIMIT)
    throw new Error(`Heavenloom: supports at most ${INSTANCE_LIMIT} visible layers in a scene.`);
  // Consecutive scheduled alternatives at the same rectangle form a linear
  // crossfade. Convert their weights to source-over alpha, avoiding the dark
  // dip of drawing two opaque skies at .5 alpha each. A lone scheduled sprite
  // keeps its ordinary opacity; missing alternatives leave transparent space.
  const opacities = frame.draws.map((draw) => draw.opacity ?? 1);
  for (let start = 0; start < frame.draws.length;) {
    const first = frame.draws[start];
    if (!first.time || first.time === 'always') {
      start++;
      continue;
    }
    const times = new Set([first.time]);
    let end = start + 1;
    while (end < frame.draws.length) {
      const next = frame.draws[end];
      if (
        !next.time ||
        next.time === 'always' ||
        times.has(next.time) ||
        next.x !== first.x ||
        next.y !== first.y ||
        next.width !== first.width ||
        next.height !== first.height
      )
        break;
      times.add(next.time);
      end++;
    }
    let front = 0;
    for (let i = end - 1; i >= start; i--) {
      const weight = frame.draws[i].opacity ?? 1;
      opacities[i] = Math.min(1, weight / Math.max(0.00000001, weight, 1 - front));
      front += weight;
    }
    start = end;
  }
  return frame.draws.map((draw, index) => ({
    draw,
    owner: index + 1,
    rect: [draw.x, draw.y, draw.width, draw.height],
    uniforms: checkedFloats([
      draw.x,
      draw.y,
      draw.width,
      draw.height,
      draw.rect.x,
      draw.rect.y,
      draw.rect.width,
      draw.rect.height,
      draw.flipX ? 1 : 0,
      draw.emissiveImage ? 1 : 0,
      draw.lit === false ? 0 : index + 1,
      draw.lit === false || draw.castShadow === false ? 0 : 1,
      opacities[index],
      draw.opacity ?? 1,
    ]),
  }));
}

/** Lights/anchors/time are excluded: only buffer-affecting changes invalidate. */
export function sceneBufferKey(frame: ResolvedFrame): string {
  return JSON.stringify([
    frame.width,
    frame.height,
    frame.draws.map((draw) => [
      draw.instanceId,
      draw.image,
      draw.emissiveImage,
      draw.rect.x,
      draw.rect.y,
      draw.rect.width,
      draw.rect.height,
      draw.x,
      draw.y,
      draw.width,
      draw.height,
      draw.flipX,
      draw.castShadow,
      draw.opacity,
      draw.time,
      draw.lit,
    ]),
  ]);
}

export function selectLights(frame: ResolvedFrame) {
  'worklet';
  if (frame.lights.length > LIGHT_LIMIT)
    throw new Error(`Heavenloom: supports at most ${LIGHT_LIMIT} lights in a scene.`);
  return frame.lights.filter((light) => (light.intensity > 0 || light.opening) && light.affects.length > 0);
}

export const SHADOW_LIMIT = 4;
/** Stable across visual flicker, ties retain scene order. */
export function selectShadowLights(frame: ResolvedFrame) {
  'worklet';
  return frame.lights
    .filter(
      (light) => light.shadows && (light.shadowIntensity ?? light.intensity) > 0 && light.affects.length > 0,
    )
    .sort((a, b) => (b.shadowIntensity ?? b.intensity) - (a.shadowIntensity ?? a.intensity))
    .slice(0, SHADOW_LIMIT);
}

/** Shafts may use spare channels, but can never displace a shadowed light. */
export function selectShadowPassLights(frame: ResolvedFrame) {
  'worklet';
  const shadowed = selectShadowLights(frame);
  const shafts = frame.lights
    .filter(
      (light) =>
        !light.shadows &&
        light.type === 'directional' &&
        (light.shafts ?? 0) > 0 &&
        light.intensity > 0 &&
        light.affects.length > 0,
    )
    .sort((a, b) => b.intensity - a.intensity);
  return [...shadowed, ...shafts.slice(0, SHADOW_LIMIT - shadowed.length)];
}

export function shadowBufferKey(frame: ResolvedFrame, post?: ScenePost): string {
  const lights = selectShadowPassLights(frame);
  if (!lights.length) return 'no-shadows';
  return JSON.stringify([
    sceneBufferKey(frame),
    frame.hour,
    post?.shadowStrength ?? 0.72,
    post?.shadowSoftness ?? 0.4,
    frame.draws.map((draw) => [draw.groundY, draw.pivotX]),
    lights.map((light) => [
      light.id,
      light.type,
      light.shadows,
      light.x,
      light.y,
      light.angle,
      light.elevation,
      light.shafts,
      light.softness,
      light.side,
      light.shadowIntensity ?? light.intensity,
    ]),
  ]);
}

/** Named uniforms for RN Skia; packLightingUniforms supplies CanvasKit order. */
export function lightingUniforms(frame: ResolvedFrame, displayScale = 1, post?: ScenePost) {
  if (!Number.isFinite(displayScale) || displayScale <= 0)
    throw new Error('Heavenloom: displayScale must be finite and greater than zero.');
  scenePassLayout(frame);
  const selected = selectLights(frame);
  const shadowed = selectShadowPassLights(frame);
  const owners = new Map(frame.draws.map((draw, index) => [draw.instanceId, index]));
  const targetWords = selected.map((light) => {
    const words = Array<number>(16).fill(0);
    for (const id of new Set(light.affects)) {
      const owner = owners.get(id);
      if (owner !== undefined) words[Math.floor(owner / 16)] += 2 ** (owner % 16);
    }
    return words;
  });
  const ambient = rgb(frame.ambient.color).map((channel) => channel * frame.ambient.intensity);
  const baseExposure = post?.exposure ?? 1;
  const night = post?.nightExposure === undefined ? 0 : skyWeights(frame.hour).night;
  const exposure = baseExposure + ((post?.nightExposure ?? baseExposure) - baseExposure) * night;
  const postValues = [post?.vignette ?? 0, post?.halo ?? 1, exposure, 0];
  const uniforms = {
    sceneSize: [frame.width, frame.height],
    displayScale,
    ambient,
    post: postValues,
    lightCount: selected.length,
    // Exact albedo review mode, including full whites, bypasses the shoulder.
    identity:
      selected.length === 0 &&
      ambient.every((value) => value === 1) &&
      postValues[0] === 0 &&
      postValues[2] === 1
        ? 1
        : 0,
    lights: Array.from({ length: LIGHT_LIMIT }, (_, i) => {
      const light = selected[i];
      return light ? [light.x, light.y, light.radius, light.intensity] : [0, 0, 1, 0];
    }),
    colors: Array.from({ length: LIGHT_LIMIT }, (_, i) => {
      const light = selected[i];
      return light ? [...rgb(light.color), light.softness] : [0, 0, 0, 0];
    }),
    shapes: Array.from({ length: LIGHT_LIMIT }, (_, i) => {
      const effect = selected[i]?.effect;
      const kind = effect ? ['point', 'beam', 'foliage', 'water', 'caustics'].indexOf(effect.shape) : 0;
      return [
        kind,
        ((effect?.angle ?? 0) * Math.PI) / 180,
        Math.cos(((effect?.spread ?? 60) * Math.PI) / 360),
        effect?.aspect ?? 1,
      ];
    }),
    patterns: Array.from({ length: LIGHT_LIMIT }, (_, i) => {
      const effect = selected[i]?.effect;
      const circular =
        !effect || (effect.shape === 'point' && (effect.angle ?? 0) === 0 && (effect.aspect ?? 1) === 1);
      return [effect?.patternScale ?? 6, effect?.time ?? 0, circular ? 1 : 0, 0];
    }),
    targets0: Array.from({ length: LIGHT_LIMIT }, (_, i) => targetWords[i]?.slice(0, 4) ?? [0, 0, 0, 0]),
    targets1: Array.from({ length: LIGHT_LIMIT }, (_, i) => targetWords[i]?.slice(4, 8) ?? [0, 0, 0, 0]),
    targets2: Array.from({ length: LIGHT_LIMIT }, (_, i) => targetWords[i]?.slice(8, 12) ?? [0, 0, 0, 0]),
    targets3: Array.from({ length: LIGHT_LIMIT }, (_, i) => targetWords[i]?.slice(12, 16) ?? [0, 0, 0, 0]),
    directions: Array.from({ length: LIGHT_LIMIT }, (_, i) => {
      const light = selected[i],
        angle = ((light?.angle ?? 0) * Math.PI) / 180;
      return [
        Math.cos(angle),
        Math.sin(angle),
        light?.type === 'directional' || light?.type === 'opening' ? 1 : 0,
        light?.shafts ?? 0,
      ];
    }),
    shadowOptions: Array.from({ length: LIGHT_LIMIT }, (_, i) => {
      const light = selected[i];
      return [
        light ? shadowed.findIndex((item) => item.id === light.id) : -1,
        light?.side === 'front' ? 0 : 1,
        light?.lightingModel ? 1 : 0,
        light?.shadows ? 1 : 0,
      ];
    }),
    rimAmount: post?.rim ?? 0.5,
  };
  packLightingUniforms(uniforms);
  return uniforms;
}

export function packLightingUniforms(u: {
  sceneSize: number[];
  displayScale: number;
  ambient: number[];
  post: number[];
  lightCount: number;
  identity: number;
  lights: number[][];
  colors: number[][];
  shapes: number[][];
  patterns: number[][];
  targets0: number[][];
  targets1: number[][];
  targets2: number[][];
  targets3: number[][];
  directions: number[][];
  shadowOptions: number[][];
  rimAmount: number;
}): number[] {
  return checkedFloats([
    ...u.sceneSize,
    u.displayScale,
    ...u.ambient,
    ...u.post,
    u.lightCount,
    u.identity,
    ...u.lights.flat(),
    ...u.colors.flat(),
    ...u.shapes.flat(),
    ...u.patterns.flat(),
    ...u.targets0.flat(),
    ...u.targets1.flat(),
    ...u.targets2.flat(),
    ...u.targets3.flat(),
    ...u.directions.flat(),
    ...u.shadowOptions.flat(),
    u.rimAmount,
  ]);
}

export interface SceneBufferBackend<Image, Surface> {
  makeSurface(width: number, height: number): Surface;
  draw(surface: Surface, rect: number[], uniforms: number[], image: Image, emission: Image): void;
  snapshot(surface: Surface): Image;
  disposeImage(image: Image): void;
  disposeSurface(surface: Surface): void;
}

/** Shared pass orchestration: adapters only translate Skia platform object APIs. */
export function renderSceneBuffers<Image, Surface>(
  frame: ResolvedFrame,
  images: Readonly<Record<string, Image>>,
  backend: SceneBufferBackend<Image, Surface>,
) {
  'worklet';
  const layout = scenePassLayout(frame);
  const albedoSurface = backend.makeSurface(frame.width, frame.height);
  let maskSurface: Surface | undefined;
  let casterSurface: Surface | undefined;
  try {
    maskSurface = backend.makeSurface(frame.width, frame.height);
    casterSurface = backend.makeSurface(frame.width, frame.height);
    for (const pass of [0, 1])
      for (const item of layout) {
        const { draw } = item;
        const image = images[draw.image],
          emission = images[draw.emissiveImage ?? draw.image];
        if (!image || !emission)
          throw new Error(`Heavenloom: missing image “${draw.image}” or its emission mask.`);
        backend.draw(
          pass === 0 ? albedoSurface : maskSurface,
          item.rect,
          [...item.uniforms, pass],
          image,
          emission,
        );
        if (pass === 1 && casterSurface && draw.lit !== false && draw.castShadow !== false)
          backend.draw(casterSurface, item.rect, [...item.uniforms, 1], image, emission);
      }
    const albedo = backend.snapshot(albedoSurface);
    try {
      const mask = backend.snapshot(maskSurface);
      try {
        return { albedo, mask, casters: casterSurface ? backend.snapshot(casterSurface) : undefined };
      } catch (error) {
        backend.disposeImage(mask);
        throw error;
      }
    } catch (error) {
      backend.disposeImage(albedo);
      throw error;
    }
  } finally {
    if (maskSurface !== undefined) backend.disposeSurface(maskSurface);
    if (casterSurface !== undefined) backend.disposeSurface(casterSurface);
    backend.disposeSurface(albedoSurface);
  }
}
