import type { ResolvedDraw, ResolvedFrame, ResolvedLight, ScenePost } from './types.ts';
import { selectShadowPassLights } from './lighting.ts';

/** Only executed at scene resolution. Owner comparisons skip the receiver itself. */
export const FRONT_SHADOW_SKSL = `
uniform shader mask;
uniform shader casters;
uniform float2 sceneSize;
uniform float2 tileOrigin;
uniform float2 light;
uniform float2 toward;
uniform float strength;
uniform float softness;
half4 main(float2 xy) {
  float2 p = xy - tileOrigin;
  float owner = float(mask.eval(floor(p) + 0.5).b);
  float2 delta = length(toward) > 0.1 ? toward * length(sceneSize) : light - p;
  float2 destination = p + delta;
  float2 perpendicular = float2(-delta.y, delta.x) / max(length(delta), 0.001);
  float blocked = 0.0;
  for (int tap = 0; tap < 3; tap++) {
    float hit = 0.0;
    for (int step = 1; step < 49; step++) {
      float t = float(step) / 49.0;
      float2 q = mix(p, destination, t) + perpendicular * (float(tap) - 1.0) * softness * t;
      half4 sample = casters.eval(floor(q) + 0.5);
      float other = abs(float(sample.b) - owner) > 0.001 ? 1.0 : 0.0;
      hit = max(hit, float(sample.r) * other);
    }
    blocked += hit / 3.0;
  }
  float v = 1.0 - strength * blocked * 0.96;
  return half4(v, v, v, 1.0);
}`;

/** Inverse projection of each independent source silhouette: hidden casters are
 * preserved, arbitrary caster counts cost bounded projected draw areas. */
export const GROUND_SHADOW_SKSL = `
uniform shader source;
uniform shader mask;
uniform float2 tileOrigin;
uniform float2 origin;
uniform float2 extent;
uniform float4 crop;
uniform float flipped;
uniform float owner;
uniform float groundY;
uniform float2 projection;
uniform float strength;
uniform float softness;
float silhouette(float2 q) {
  float2 pixel = (q - origin) * crop.zw / extent;
  if (pixel.x < 0.0 || pixel.y < 0.0 || pixel.x >= crop.z || pixel.y >= crop.w) return 0.0;
  pixel = floor(pixel);
  if (flipped > 0.5) pixel.x = crop.z - 1.0 - pixel.x;
  return source.eval(crop.xy + pixel + 0.5).a > 0.0 ? 1.0 : 0.0;
}
half4 main(float2 xy) {
  float2 p = xy - tileOrigin;
  float receiver = floor(float(mask.eval(floor(p) + 0.5).b) * 255.0 + 0.5);
  if (p.y < groundY || abs(receiver - owner) < 0.5) return half4(1.0);
  float h = (p.y - groundY) / projection.y;
  float2 q = float2(p.x - h * projection.x, groundY - h);
  float blur = softness * (0.25 + h / max(1.0, groundY - origin.y));
  float occ = (silhouette(q) * 2.0 + silhouette(q + float2(blur, 0.0)) + silhouette(q - float2(blur, 0.0))
    + silhouette(q + float2(0.0, blur)) + silhouette(q - float2(0.0, blur))) / 6.0;
  float fade = 1.0 - clamp(h / max(1.0, groundY - origin.y), 0.0, 1.0) * 0.6;
  float v = 1.0 - strength * occ * fade * 0.96;
  return half4(v, v, v, 1.0);
}`;

/** Store four visibilities in premultiplied RGBA; lighting unpacks RGB / A.
 * All intermediate shadow tiles have alpha=1, so Darken is a true minimum. */
export const PACK_SHADOW_SKSL = `
uniform shader tiles;
uniform float2 sceneSize;
half4 main(float2 xy) {
  float2 p = xy - float2(0.0, sceneSize.y * 2.0);
  float r = tiles.eval(p).r;
  float g = tiles.eval(p + float2(sceneSize.x, 0.0)).r;
  float b = tiles.eval(p + float2(0.0, sceneSize.y)).r;
  float a = tiles.eval(p + sceneSize).r;
  return half4(r * a, g * a, b * a, a);
}`;

export function groundProjection(draw: ResolvedDraw, light: ResolvedLight): [number, number] {
  'worklet';
  if (light.type === 'directional' || light.type === 'opening') {
    const angle = ((light.angle ?? 270) * Math.PI) / 180;
    const reach = 1 / Math.tan((Math.max(0.5, light.elevation ?? 45) * Math.PI) / 180);
    return [-Math.cos(angle) * reach, Math.max(0.04, 0.28 * reach)];
  }
  const height = Math.max((draw.groundY ?? draw.y + draw.height) - light.y, 24);
  return [
    Math.max(-1.6, Math.min(1.6, ((draw.pivotX ?? draw.x + draw.width / 2) - light.x) / height)),
    Math.max(0.12, Math.min(0.45, 30 / height)),
  ];
}

export interface ShadowBackend<Image, Surface> {
  clear(surface: Surface): void;
  draw(
    surface: Surface,
    rect: number[],
    effect: 'front' | 'ground' | 'pack',
    uniforms: number[],
    images: Image[],
    darken?: boolean,
  ): void;
  snapshot(surface: Surface, rect?: number[]): Image;
  disposeImage(image: Image): void;
}

/** The caller retains one GPU surface (2W x 3H), never a context per frame.
 * Four grayscale tiles are composed then packed into one W x H RGBA texture. */
export function renderShadowMap<Image, Surface>(
  surface: Surface,
  frame: ResolvedFrame,
  images: Readonly<Record<string, Image>>,
  mask: Image,
  casters: Image,
  backend: ShadowBackend<Image, Surface>,
  post?: ScenePost,
): Image {
  'worklet';
  const { width: w, height: h } = frame;
  const strength = post?.shadowStrength ?? 0.72,
    softness = post?.shadowSoftness ?? 0.4;
  backend.clear(surface);
  selectShadowPassLights(frame).forEach((light, channel) => {
    const tx = (channel % 2) * w,
      ty = Math.floor(channel / 2) * h;
    const blur = (softness + light.softness) * 2;
    if (light.side === 'front' && light.type !== 'directional') {
      backend.draw(
        surface,
        [tx, ty, w, h],
        'front',
        [w, h, tx, ty, light.x, light.y, 0, 0, strength, blur * 2],
        [mask, casters],
      );
    } else {
      if (light.type === 'directional' && (light.shafts ?? 0) > 0) {
        const radians = ((light.angle ?? 270) * Math.PI) / 180;
        backend.draw(
          surface,
          [tx, ty, w, h],
          'front',
          [w, h, tx, ty, 0, 0, Math.cos(radians), Math.sin(radians), (light.shafts ?? 0) * 0.35, blur * 2],
          [mask, casters],
        );
      }
      if (light.shadows)
        frame.draws.forEach((draw, index) => {
          if (draw.lit === false || draw.castShadow === false || draw.opacity === 0) return;
          const fy = draw.groundY ?? draw.y + draw.height;
          const height = Math.max(0, fy - draw.y),
            nearHeight = Math.max(0, fy - draw.y - draw.height);
          if (height <= nearHeight) return;
          const projection = groundProjection(draw, light),
            dx = height * projection[0],
            nearDx = nearHeight * projection[0];
          const left = Math.max(0, Math.min(draw.x + nearDx, draw.x + dx) - blur * 3);
          const top = Math.max(0, fy + nearHeight * projection[1] - blur * 2);
          const right = Math.min(
            w,
            Math.max(draw.x + draw.width + nearDx, draw.x + draw.width + dx) + blur * 3,
          );
          const bottom = Math.min(h, fy + height * projection[1] + blur * 2);
          if (right <= left || bottom <= top) return;
          backend.draw(
            surface,
            [tx + left, ty + top, right - left, bottom - top],
            'ground',
            [
              tx,
              ty,
              draw.x,
              draw.y,
              draw.width,
              draw.height,
              draw.rect.x,
              draw.rect.y,
              draw.rect.width,
              draw.rect.height,
              draw.flipX ? 1 : 0,
              index + 1,
              fy,
              ...projection,
              strength * (draw.opacity ?? 1),
              blur,
            ],
            [images[draw.image], mask],
            true,
          );
        });
    }
  });
  const tiles = backend.snapshot(surface);
  try {
    backend.draw(surface, [0, h * 2, w, h], 'pack', [w, h], [tiles]);
    return backend.snapshot(surface, [0, h * 2, w, h]);
  } finally {
    backend.disposeImage(tiles);
  }
}
