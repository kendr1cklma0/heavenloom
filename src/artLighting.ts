import type { ResolvedFrame, ScenePost } from './types.ts';
import { LIGHTING_SKSL, rgb, selectLights } from './lighting.ts';
import { skyPalette, skyAmbient } from './skyCycle.ts';
import { bounceUniforms, type SourcePixels } from './bounce.ts';

export function hasArtLighting(frame: ResolvedFrame, post?: ScenePost): boolean {
  return (
    !!frame.lightMask ||
    frame.lights.some((light) => !!light.opening) ||
    (post?.contrast ?? 1) !== 1 ||
    (post?.saturation ?? 1) !== 1 ||
    post?.shadowTintDusk !== undefined ||
    post?.shadowTintNight !== undefined ||
    (post?.shadowTint ?? '#ffffff').toLowerCase() !== '#ffffff' ||
    (post?.highlightTint ?? '#ffffff').toLowerCase() !== '#ffffff'
  );
}

/** The original shader is kept intact for byte-identical legacy scenes. This
 * variant adds two texture samples and bounded opening/dust arithmetic; all
 * aperture tracing and projection have already run in the cached GPU pass. */
export const ART_LIGHTING_SKSL = LIGHTING_SKSL.replace(
  'uniform float rimAmount;',
  `uniform float rimAmount;
uniform shader paintMask;
uniform shader openingMap;
uniform float4 artPost;
uniform float3 shadowTint;
uniform float3 highlightTint;
uniform float gradeEnabled;
uniform float4 aperture[16];
uniform float4 skyFlags[16];
uniform float clock;
uniform float hour;
uniform float ambientFloor;
uniform float3 skyTint;
uniform float starAmount;
uniform float hazeDepth[16];
uniform float spriteShoulder;
float artHash(float2 p) { return fract(sin(dot(p, float2(127.1,311.7))) * 43758.5453); }
float3 skyColor(float2 p) {
  float star = starAmount > 0.0 ? step(0.995, artHash(floor(p))) * starAmount : 0.0;
  return skyTint + star * float3(0.6,0.7,0.9);
}
float dustMote(float2 p, float count, float speed) {
  float2 drift = float2(clock * speed * 0.7, clock * speed * 1.4);
  float2 q = p + drift, cell = floor(q / 16.0);
  float density = min(1.0, count * 256.0 / (sceneSize.x * sceneSize.y));
  float active = step(1.0 - density, artHash(cell + 71.0));
  float2 mote = cell * 16.0 + floor(float2(artHash(cell), artHash(cell + 19.0)) * 16.0);
  float2 d = abs(floor(q) - mote);
  return active * (1.0 - step(0.5, max(d.x,d.y)));
}`,
)
  .replace(
    'if (identity > 0.5) return base;',
    `half4 painted = paintMask.eval(uv);
  float darkness = artPost.x > 0.5 ? float(painted.r) : 0.0;
  float reach = artPost.y > 0.5 ? float(painted.g) : 1.0;
  if (identity > 0.5 && darkness == 0.0 && gradeEnabled < 0.5 && lightCount == 0.0) return base;`,
  )
  .replace(
    'float3 illumination = ambient;',
    'float skyCoverage = 0.0;\n  float3 illumination = ambient * (1.0 - darkness * (1.0 - ambientFloor));',
  )
  .replace(
    'float3 halo = float3(0.0);',
    `float3 halo = float3(0.0);
  float sprite = 0.0;
  float beamEnergy = 0.0;
  if(spriteShoulder > 0.0 && ownerIndex >= 0.0) {
    // Unused skyFlags.w carries sixteen exact owner words, resolved on CPU.
    float spriteWord = skyFlags[0].w;
    // The usual <=16-owner scene takes one comparison, not a 16-way lookup.
    if(group > 0.5) {
      ${Array.from({ length: 14 }, (_, i) => `if(group > ${14.5 - i}) spriteWord = skyFlags[${15 - i}].w;`).join(' else ')}
      else spriteWord = skyFlags[1].w;
    }
    sprite = mod(floor(spriteWord / divisor),2.0);
  }`,
  )
  .replace('if (lights[i].w <= 0.0) continue;', '')
  .replace(
    'float radius = max(lights[i].z, 0.001);',
    `float4 opening = float4(0.0);
    if (aperture[i].x >= 0.0) {
      float2 samplePoint = colors[i].a < 0.01 ? uv : p;
      opening = float4(openingMap.eval(clamp(samplePoint,float2(0.5),sceneSize-0.5) + float2(0.0, aperture[i].x * sceneSize.y)));
      skyCoverage = max(skyCoverage, opening.b * receives * skyFlags[i].z);
    }
    if (lights[i].w <= 0.0) continue;
    float radius = max(lights[i].z, 0.001);`,
  )
  .replace(
    'float body = m.r > 0.5',
    `if (aperture[i].x >= 0.0) falloff = max(opening.r, opening.g * max(float(m.r),sprite) * 0.55);
    // An authored wall plane extends the floor-only painted receiving area
    // onto shelves. Its cached patch still supplies the exact pane silhouette.
    float receiverReach = aperture[i].x >= 0.0 && (max(float(m.r),sprite) > 0.5 || (skyFlags[i].x > 1.5 && opening.r > 0.0)) ? 1.0 : reach;
    float lightMaskWeight = (skyFlags[i].x > 0.5 ? receiverReach : 1.0) * (skyFlags[i].y > 0.5 ? 1.0 - darkness : 1.0);
    falloff *= lightMaskWeight;
    float body = m.r > 0.5`,
  )
  .replace(
    'illumination += colors[i].rgb',
    `if (aperture[i].x >= 0.0 && m.r > 0.5) body = 1.0;
    illumination += colors[i].rgb`,
  )
  .replace(
    '    illumination += colors[i].rgb',
    `    if(sprite > 0.5 && aperture[i].x >= 0.0) beamEnergy += lights[i].w * falloff * receives;
    illumination += colors[i].rgb`,
  )
  .replace(
    'float3 col = float3(base.rgb) * illumination;',
    `if(sprite > 0.5 && beamEnergy > 0.0) {
    float peak = max(illumination.r,max(illumination.g,illumination.b));
    float excess = max(0.0,peak-1.35);
    illumination *= (min(peak,1.35)+excess/(1.0+3.0*spriteShoulder*excess))/max(peak,0.00001);
    halo *= mix(float3(1.0),float3(base.rgb)/max(float(base.a),0.00001),spriteShoulder)
      /(1.0+12.0*spriteShoulder*beamEnergy);
  }
  float3 col = mix(float3(base.rgb) * illumination, skyColor(uv) * float(base.a), skyCoverage);`,
  )
  .replace(
    'col = (min(straight, float3(0.8)) + k / (1.0 + 5.0 * k)) * alpha;',
    `if(sprite > 0.5 && beamEnergy > 0.0) {
    float peak = max(straight.r,max(straight.g,straight.b));
    float excess = max(0.0,peak-0.72);
    col = straight * ((min(peak,0.72)+0.21*excess/(0.21+excess))/max(peak,0.00001)) * alpha;
  } else col = (min(straight, float3(0.8)) + k / (1.0 + 5.0 * k)) * alpha;`,
  )
  .replace(
    'if (directional > 0.5) {\n      // Reuse',
    `if (aperture[i].x >= 0.0) {
      float mote = dustMote(uv, aperture[i].z, aperture[i].w) * opening.g;
      float depthLift=1.0;
      if(hazeDepth[i]>0.0)depthLift+=hazeDepth[i]*(1.0-smoothstep(0.35,0.8,p.y/sceneSize.y));
      halo += colors[i].rgb * lights[i].w * (opening.g * aperture[i].y * 0.13 * depthLift + mote * 0.65)
        * max(receives, 1.0 - float(m.a));
      continue;
    }
    if (directional > 0.5) {
      // Reuse`,
  )
  // Darkness controls receiving surfaces, not air. Multiplying haze by this
  // pixel mask clipped columns at polygon edges and bent them around strokes.
  .replace(
    'return half4(min(col, float3(alpha)), alpha);',
    `if (gradeEnabled > 0.5) {
    float3 graded = col / max(alpha, 0.00001);
    float luminance = dot(graded, float3(0.2126,0.7152,0.0722));
    graded *= mix(shadowTint, highlightTint, smoothstep(0.08,0.75,luminance));
    luminance = dot(graded, float3(0.2126,0.7152,0.0722));
    graded = mix(float3(luminance), graded, artPost.w);
    graded = max(float3(0.0), (graded - 0.18) * artPost.z + 0.18);
    col = graded * alpha;
  }
  return half4(min(col, float3(alpha)), alpha);`,
  );

export const BOUNCE_LIGHTING_SKSL = ART_LIGHTING_SKSL.replace(
  'uniform float spriteShoulder;',
  `uniform float spriteShoulder;
uniform float4 bouncePlane0[16];
uniform float4 bouncePlane1[16];
uniform float4 bounceColor0[16];
uniform float4 bounceColor1[16];
float3 patchBounce(float2 p,float4 plane,float4 color) {
  if(color.a<=0.0)return float3(0.0);
  float2 d=p-plane.xy;
  d.x=max(0.0,abs(d.x)-plane.z)/85.0;
  d.y=max(0.0,abs(d.y)-plane.w)/(d.y<0.0?95.0:32.0);
  return color.rgb*exp(-1.5*dot(d,d));
}`,
).replace(
  '    illumination += colors[i].rgb',
  `    if(bounceColor0[i].a>0.0||bounceColor1[i].a>0.0){
      float3 fill=patchBounce(p,bouncePlane0[i],bounceColor0[i])+patchBounce(p,bouncePlane1[i],bounceColor1[i]);
      illumination+=fill*receives*(1.0-darkness*(1.0-ambientFloor));
    }
    illumination += colors[i].rgb`,
);

// A mask/grade-only scene has no aperture child, sky/dust functions or opening
// loop. Keep the plain art uniform layout so host transport stays fixed-size.
const maskDeclarations = ART_LIGHTING_SKSL.slice(
  ART_LIGHTING_SKSL.indexOf('uniform shader paintMask;'),
  ART_LIGHTING_SKSL.indexOf('float artHash('),
).replace('uniform shader openingMap;\n', '');
const gradeCode = ART_LIGHTING_SKSL.slice(
  ART_LIGHTING_SKSL.indexOf('  if (gradeEnabled > 0.5) {'),
  ART_LIGHTING_SKSL.lastIndexOf('  return half4(min(col, float3(alpha)), alpha);'),
);
export const MASK_LIGHTING_SKSL = LIGHTING_SKSL.replace(
  'uniform float rimAmount;',
  `uniform float rimAmount;\n${maskDeclarations}`,
)
  .replace(
    'if (identity > 0.5) return base;',
    `half4 painted=paintMask.eval(uv);
  float darkness=artPost.x>0.5?float(painted.r):0.0;
  float reach=artPost.y>0.5?float(painted.g):1.0;
  if(identity>0.5&&darkness==0.0&&gradeEnabled<0.5&&lightCount==0.0)return base;`,
  )
  .replace(
    'float3 illumination = ambient;',
    'float3 illumination = ambient*(1.0-darkness*(1.0-ambientFloor));',
  )
  .replace(
    'float body = m.r > 0.5',
    `falloff*=(skyFlags[i].x>0.5?reach:1.0)*(skyFlags[i].y>0.5?1.0-darkness:1.0);
    float body = m.r > 0.5`,
  )
  .replace(
    'return half4(min(col, float3(alpha)), alpha);',
    gradeCode + '  return half4(min(col, float3(alpha)), alpha);',
  );

export function hasBounce(frame: ResolvedFrame) {
  'worklet';
  return selectLights(frame).some((light) => (light.opening?.bounce ?? 0) > 0);
}
export function packArtUniforms(
  frame: ResolvedFrame,
  post?: ScenePost,
  sourcePixels?: SourcePixels,
): number[] {
  const selected = selectLights(frame),
    openings = frame.lights.filter((light) => light.opening);
  const sky = skyPalette(frame.hour);
  const shade =
    post?.shadowTintDusk !== undefined || post?.shadowTintNight !== undefined
      ? skyAmbient(
          {
            day: { color: post?.shadowTint ?? '#ffffff', intensity: 1 },
            dusk: { color: post?.shadowTintDusk ?? post?.shadowTint ?? '#ffffff', intensity: 1 },
            night: { color: post?.shadowTintNight ?? post?.shadowTint ?? '#ffffff', intensity: 1 },
          },
          frame.hour,
        ).color
      : (post?.shadowTint ?? '#ffffff');
  const grade =
    (post?.contrast ?? 1) !== 1 ||
    (post?.saturation ?? 1) !== 1 ||
    shade.toLowerCase() !== '#ffffff' ||
    (post?.highlightTint ?? '#ffffff').toLowerCase() !== '#ffffff';
  const bounce = hasBounce(frame)
    ? selected.map((light) => bounceUniforms(frame, light, sourcePixels))
    : undefined;
  const spriteOwners = Array<number>(16).fill(0);
  if (openings.length && (post?.spriteShoulder ?? 0.75) > 0)
    frame.draws.forEach((draw, i) => {
      const backdrop =
        draw.castShadow === false &&
        draw.x <= 0 &&
        draw.y <= 0 &&
        draw.x + draw.width >= frame.width &&
        draw.y + draw.height >= frame.height;
      if (!backdrop) spriteOwners[Math.floor(i / 16)] += 2 ** (i % 16);
    });
  return [
    frame.lightMask ? 1 : 0,
    frame.lightMask?.reach ? 1 : 0,
    post?.contrast ?? 1,
    post?.saturation ?? 1,
    ...rgb(shade),
    ...rgb(post?.highlightTint ?? '#ffffff'),
    grade ? 1 : 0,
    // Window haze gain is a frame constant; no extra work in the display pass.
    ...Array.from({ length: 16 }, (_, i) => {
      const light = selected[i],
        opening = light?.opening;
      return [
        opening ? openings.findIndex((item) => item.id === light.id) : -1,
        (opening?.haze ?? 0.5) * (opening?.kind === 'window' ? 2.7 : 1),
        opening?.dust?.count ?? 0,
        opening?.dust?.speed ?? 1,
      ];
    }).flat(),
    ...Array.from({ length: 16 }, (_, i) => {
      const light = selected[i],
        opening = light?.opening,
        projectedReceiver =
          opening?.kind === 'window' || opening?.planes.some((plane) => plane.wallY !== undefined);
      return [
        (light?.sky ? 1 : 0) + (projectedReceiver ? 2 : 0),
        light?.obeyDarkness ? 1 : 0,
        opening?.skyTint === false ? 0 : 1,
        spriteOwners[i],
      ];
    }).flat(),
    frame.timeSeconds ?? 0,
    frame.hour,
    post?.darknessFloor ?? 0.25,
    ...sky.color,
    sky.stars,
    ...Array.from({ length: 16 }, (_, i) => selected[i]?.opening?.hazeDepth ?? 0),
    openings.length ? (post?.spriteShoulder ?? 0.75) : 0,
    ...(bounce
      ? [
          ...[0, 1].flatMap((plane) =>
            Array.from({ length: 16 }, (_, i) => bounce[i]?.[plane]?.geometry ?? [0, 0, 0, 0]).flat(),
          ),
          ...[0, 1].flatMap((plane) =>
            Array.from({ length: 16 }, (_, i) => {
              const energy = bounce[i]?.[plane]?.energy;
              return energy ? [...energy, Math.max(...energy)] : [0, 0, 0, 0];
            }).flat(),
          ),
        ]
      : []),
  ];
}
