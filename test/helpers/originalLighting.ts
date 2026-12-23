// The first released lighting shader, frozen for byte compatibility tests.
export const LEGACY_LIGHTING_SKSL = `
uniform shader albedo;
uniform shader mask;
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

half4 main(float2 xy) {
  float2 p = xy / displayScale;
  float2 uv = floor(p) + 0.5;
  half4 base = albedo.eval(uv);
  if (identity > 0.5) return base;
  half4 m = mask.eval(uv);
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
    float dist = length(delta);
    float2 direction = float2(cos(shapes[i].y), sin(shapes[i].y));
    float along = dot(delta, direction);
    float across = dot(delta, float2(-direction.y, direction.x));
    float aspect = max(0.05, shapes[i].w);
    float distanceToLight = length(float2(along, across / aspect)) / radius;
    float falloff = pow(max(0.0, 1.0 - distanceToLight), mix(0.8, 2.2, colors[i].a));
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
    illumination += colors[i].rgb * lights[i].w * falloff * receives;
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

import { SCENE_SKSL, lightingUniforms, packLightingUniforms, renderSceneBuffers } from '../../src/lighting.ts';
import type { ResolvedFrame, ScenePost } from '../../src/types.ts';
export function renderLegacyFrame(
  ck: any,
  frame: ResolvedFrame,
  images: Record<string, any>,
  scale: number,
  post?: ScenePost,
) {
  const sceneEffect = ck.RuntimeEffect.Make(SCENE_SKSL),
    effect = ck.RuntimeEffect.Make(LEGACY_LIGHTING_SKSL);
  const backend = {
    makeSurface(w: number, h: number) {
      const surface = ck.MakeSurface(w, h);
      surface.getCanvas().clear(ck.TRANSPARENT);
      return surface;
    },
    draw(surface: any, rect: number[], values: number[], image: any, emission: any) {
      const children = [image, emission].map((texture) =>
        texture.makeShaderOptions(
          ck.TileMode.Decal,
          ck.TileMode.Decal,
          ck.FilterMode.Nearest,
          ck.MipmapMode.None,
        ),
      );
      const shader = sceneEffect.makeShaderWithChildren(values, children),
        paint = new ck.Paint();
      try {
        paint.setShader(shader);
        paint.setAntiAlias(false);
        surface.getCanvas().drawRect(ck.XYWHRect(...rect), paint);
      } finally {
        paint.delete();
        shader.delete();
        children.forEach((child) => child.delete());
      }
    },
    snapshot(surface: any) {
      surface.flush();
      return surface.makeImageSnapshot();
    },
    disposeImage(image: any) {
      image.delete();
    },
    disposeSurface(surface: any) {
      surface.dispose();
    },
  };
  const buffers = renderSceneBuffers(frame, images, backend),
    surface = backend.makeSurface(frame.width * scale, frame.height * scale);
  const children = [buffers.albedo, buffers.mask].map((image) =>
    image.makeShaderOptions(ck.TileMode.Decal, ck.TileMode.Decal, ck.FilterMode.Nearest, ck.MipmapMode.None),
  );
  const shader = effect.makeShaderWithChildren(
      packLightingUniforms(lightingUniforms(frame, scale, post)).slice(0, 524),
      children,
    ),
    paint = new ck.Paint();
  try {
    paint.setShader(shader);
    surface.getCanvas().drawRect(ck.XYWHRect(0, 0, frame.width * scale, frame.height * scale), paint);
    surface.flush();
    return surface.makeImageSnapshot();
  } finally {
    paint.delete();
    shader.delete();
    children.forEach((child) => child.delete());
    surface.dispose();
    buffers.albedo.delete();
    buffers.mask.delete();
    buffers.casters?.delete();
    sceneEffect.delete();
    effect.delete();
  }
}
