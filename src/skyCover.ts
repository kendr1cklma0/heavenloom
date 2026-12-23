import type { PixelSelection, ResolvedDraw, ResolvedFrame, ResolvedSkyCover } from './types.ts';
import { selectLights } from './lighting.ts';
import { openingSlope } from './openings.ts';

const areaIds = new WeakMap<PixelSelection, number>();
let nextArea = 0;
/** Immutable selections have stable identities; clocks never walk/serialize RLE. */
export function skyCoverAreaKey(width: number, height: number, covers: ResolvedSkyCover[]) {
  return (
    `${width}:${height}:` +
    covers
      .map((cover) => {
        const area = cover.canopy?.area;
        if (!area) return 0;
        if (!areaIds.has(area)) areaIds.set(area, ++nextArea);
        return areaIds.get(area);
      })
      .join(',')
  );
}
export function hasSkyCover(frame: ResolvedFrame) {
  return !!frame.skyCovers?.length;
}

const receiverIds = new WeakMap<string[], number>();
let nextReceiver = 0;
/** Owner layout may change at sky crossfades; animation positions do not.
 * Never serialize list contents or rebuild their GPU table on a clock tick. */
export function skyCoverReceiverKey(draws: ResolvedDraw[], covers: ResolvedSkyCover[]) {
  return (
    JSON.stringify(draws.map((draw) => draw.instanceId)) +
    '|' +
    covers
      .flatMap((cover) =>
        [cover.clouds?.affects, cover.canopy?.affects].map((list) => {
          if (!list) return 0;
          if (!receiverIds.has(list)) receiverIds.set(list, ++nextReceiver);
          return receiverIds.get(list);
        }),
      )
      .join(':')
  );
}
/** 256 owner texels x four rows (cloud/canopy for each of two sources).
 * Called on cache misses only. Existing mask B supplies the GPU owner index. */
export function skyCoverReceiverAtlas(frame: ResolvedFrame) {
  'worklet';
  const width = 256,
    height = 4,
    pixels = new Uint8Array(width * height * 4);
  for (let slot = 0; slot < 2; slot++)
    for (let kind = 0; kind < 2; kind++) {
      const cover = frame.skyCovers?.[slot],
        list = (kind === 0 ? cover?.clouds : cover?.canopy)?.affects;
      for (let owner = 0; owner < 256; owner++) {
        const offset = ((slot * 2 + kind) * 256 + owner) * 4;
        pixels[offset] =
          !list || (owner > 0 && !!frame.draws[owner - 1] && list.includes(frame.draws[owner - 1].instanceId))
            ? 255
            : 0;
        pixels[offset + 3] = 255;
      }
    }
  return { width, height, pixels };
}

/** Only called on an area cache miss. Two opaque RGBA tiles, nearest sampled.
 * R is the painted area; G marks whole columns that contain any of it, so an
 * upright actor crossing the canopy is lit without painting the wall behind. */
export function skyCoverAtlas(frame: ResolvedFrame) {
  'worklet';
  const width = frame.width,
    height = frame.height * Math.max(1, frame.skyCovers?.length ?? 0);
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  frame.skyCovers?.forEach((cover, slot) => {
    const area = cover.canopy?.area;
    if (!area) return;
    const start = slot * frame.width * frame.height,
      columns = new Uint8Array(frame.width);
    for (let i = 0; i < area.runs.length; i += 2)
      for (let p = area.runs[i]; p < area.runs[i] + area.runs[i + 1]; p++) {
        pixels[(start + p) * 4] = 255;
        columns[p % frame.width] = 255;
      }
    for (let p = 0; p < frame.width * frame.height; p++)
      pixels[(start + p) * 4 + 1] = columns[p % frame.width];
  });
  return { width, height, pixels };
}

export function packSkyCoverUniforms(frame: ResolvedFrame): number[] {
  'worklet';
  const covers = frame.skyCovers ?? [],
    time = frame.timeSeconds ?? 0;
  const selected = selectLights(frame);
  const pairs = <T>(fn: (cover: ResolvedSkyCover | undefined, index: number) => T[]) =>
    [0, 1].flatMap((i) => fn(covers[i], i));
  return [
    ...Array.from({ length: 16 }, (_, i) => {
      const light = selected[i],
        weights = light?.skyCoverWeights;
      return [weights?.[0] ?? 0, weights?.[1] ?? 0, light?.type === 'directional' ? 1 : 0, 0];
    }).flat(),
    ...[0, 1].flatMap((slot) =>
      Array.from(
        { length: 16 },
        (_, i) =>
          selected[i]?.skyCoverColors?.[slot] ??
          Array<number>(3).fill(selected[i]?.skyCoverWeights?.[slot] ?? 0),
      ).flat(),
    ),
    ...pairs((cover) => {
      const c = cover?.clouds;
      return c ? [c.scale, c.coverage, c.bands ?? 0, c.strength ?? 0.7] : [1, 0, 0, 0];
    }),
    ...pairs((cover) => {
      const c = cover?.clouds;
      return [
        time * (c?.speed ?? 0),
        ((time * Math.abs(c?.speed ?? 0)) / Math.max(1, c?.scale ?? 1)) * 0.08,
        c?.height ?? 80,
        c?.seed ?? 0,
      ];
    }),
    ...pairs((cover) => {
      const c = cover?.canopy;
      return c ? [c.scale, c.openness, c.bands ?? 4, c.strength ?? 0.7] : [1, 1, 0, 0];
    }),
    ...pairs((cover) => {
      const c = cover?.canopy,
        phase = time * (c?.swaySpeed ?? 0.16) * Math.PI * 2;
      return [
        Math.sin(phase) * (c?.sway ?? 1),
        (Math.cos(phase) - 1) * (c?.sway ?? 1) * 0.35,
        c?.height ?? 16,
        c?.seed ?? 1,
      ];
    }),
    ...pairs((cover) => [
      openingSlope(cover?.angle),
      cover?.canopy?.area ? 1 : 0,
      cover?.clouds?.shafts ?? 0,
      cover?.canopy?.shafts ?? 0,
    ]),
    ...pairs((cover) => [cover?.canopy?.spotGain ?? 14]),
    ...pairs((cover) => [
      cover?.canopy?.floorY ?? cover?.floorY ?? -1,
      time * (cover?.canopy?.swaySpeed ?? 0.16) * Math.PI * 4,
      cover?.canopy?.shimmer ?? 0.55,
      0,
    ]),
  ];
}

// Modular integer hash avoids implementation-dependent sin hashes. Inputs stay
// small enough for exact Float32 integer arithmetic on CPU, Metal and WebGL.
export const SKY_COVER_SKSL = `
uniform shader canopyMap;
uniform shader coverReceivers;
uniform float4 coverLinks[16];
uniform float3 coverColor0[16];
uniform float3 coverColor1[16];
uniform float4 cloudShape[2];
uniform float4 cloudMotion[2];
uniform float4 canopyShape[2];
uniform float4 canopyMotion[2];
uniform float4 coverGeometry[2];
uniform float spotGain[2];
uniform float4 canopyStyle[2];
float coverHash(float3 p) {
  p = mod(p, 251.0);
  float n = mod(p.x * 17.0 + p.y * 59.0 + p.z * 113.0, 251.0);
  return mod(n * n * 13.0 + n * 7.0, 251.0) / 250.0;
}
float coverNoise(float3 p) {
  float3 cell = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  float a = mix(coverHash(cell),coverHash(cell+float3(1,0,0)),f.x);
  float b = mix(coverHash(cell+float3(0,1,0)),coverHash(cell+float3(1,1,0)),f.x);
  float c = mix(coverHash(cell+float3(0,0,1)),coverHash(cell+float3(1,0,1)),f.x);
  float d = mix(coverHash(cell+float3(0,1,1)),coverHash(cell+float3(1,1,1)),f.x);
  return mix(mix(a,b,f.y),mix(c,d,f.y),f.z);
}
float coverGap(float n,float open,float bands) {
  if(open<=0.0)return 0.0;
  if(open>=1.0)return 1.0;
  if(bands<0.5)return step(1.0-open,n);
  return floor(clamp((n-(1.0-open))/.18+.5,0.0,1.0)*bands+.5)/bands;
}
// Sunlight through leaves: six soft gaps per cluster add up to one irregular
// patch with loose specks around it. A cluster never reaches further than .7
// spacing from its anchor, so four cells always suffice whatever the density.
float leafSpots(float2 p,float4 shape,float seed,float4 style) {
  float size=clamp(shape.x,1.0,16.0),spacing=size*4.0;
  float2 cell=floor(p/spacing-.5);
  float sum=0.0;
  for(int dy=0;dy<=1;dy++)for(int dx=0;dx<=1;dx++){
    float2 c=cell+float2(float(dx),float(dy));
    float group=coverHash(float3(floor(c*.4),seed+43.0));
    if(coverHash(float3(c,seed+13.0))>shape.y*(.45+.8*group))continue;
    float2 anchor=(c+.3+.4*float2(coverHash(float3(c,seed)),coverHash(float3(c,seed+7.0))))*spacing;
    float2 local=abs(p-anchor);
    if(max(local.x,local.y)>spacing*.7)continue;
    for(int j=0;j<6;j++){
      float z=seed+float(j)*29.0;
      float h=coverHash(float3(c,z+19.0));
      float radius=size*(j==0?.85+.5*h:.25+.8*h*h);
      float2 center=anchor+(float2(coverHash(float3(c,z+23.0)),coverHash(float3(c,z+31.0)))-.5)*size*(j==0?1.0:3.4);
      float2 d=(p-center)/radius;
      float k=max(0.0,1.0-dot(d,d));
      if(k>0.0){
        if(coverHash(float3(c,z+47.0))<style.z){
          float phase=coverHash(float3(c,z+53.0))*6.2831853;
          float rate=.75+.5*coverHash(float3(c,z+59.0));
          k*=smoothstep(-.9,.6,sin(style.y*rate+phase));
        }
        sum+=k;
      }
    }
  }
  float v=clamp(sum*1.25,0.0,1.0);
  return shape.z<.5?step(.5,v):floor(v*shape.z+.5)/shape.z;
}
// x=base transmission, y=air shafts, z=spot gain. Filtering is per source and
// per cover, so an excluded owner receives the original directional light.
float3 coverAt(float2 p,int slot,float owner,float caster) {
  float4 c=slot==0?cloudShape[0]:cloudShape[1],cm=slot==0?cloudMotion[0]:cloudMotion[1];
  float4 l=slot==0?canopyShape[0]:canopyShape[1],lm=slot==0?canopyMotion[0]:canopyMotion[1],g=slot==0?coverGeometry[0]:coverGeometry[1];
  float gain=slot==0?spotGain[0]:spotGain[1];
  float4 style=slot==0?canopyStyle[0]:canopyStyle[1];
  float cloud=1.0,leaf=1.0,air=0.0,spot=0.0;
  float cloudOwner=float(coverReceivers.eval(float2(owner+.5,float(slot*2)+.5)).r);
  float leafOwner=float(coverReceivers.eval(float2(owner+.5,float(slot*2)+1.5)).r);
  if(cloudOwner>.5 && c.y>0.0 && (c.w>0.0||g.z>0.0)) {
    float3 q=float3((p.x-g.x*(p.y+cm.z)-cm.x)/c.x,p.y/(c.x*3.0),cm.y+cm.w);
    float n=coverNoise(q)*.75+coverNoise(q*2.03+17.0)*.25;
    float gap=coverGap(n,1.0-c.y,c.z);
    cloud=1.0-c.w*(1.0-gap); air+=g.z*gap;
  }
  float area=1.0;
  if(g.y>0.5){
    float4 painted=float4(canopyMap.eval(p+float2(0.0,float(slot)*sceneSize.y)));
    area=caster>.5?painted.g:painted.r;
  }
  if(leafOwner>.5 && area>0.5 && l.y<1.0 && (l.w>0.0||g.w>0.0)) {
    float slope=clamp(g.x,-.65,.65)*.5;
    // A side view foreshortens the floor; upright surfaces stretch the light.
    float flatten=style.x>=0.0&&p.y>=style.x&&caster<.5?2.5:.75;
    float2 q=float2(p.x-slope*(p.y+lm.z)-lm.x,(p.y-style.x)*flatten+style.x-lm.y);
    float gap=l.y<=0.0?0.0:leafSpots(q,l,lm.w,style);
    leaf=1.0-.1*l.w*(1.0-gap);
    spot=gain*l.w*gap*cloud;
    // Air is a separate, much fainter field, never a surface streak mask.
    float3 aq=float3((p.x-g.x*(p.y+lm.z)-lm.x)/max(6.0,l.x*3.0),p.y/max(30.0,l.x*15.0),lm.w);
    air+=g.w*coverGap(coverNoise(aq),l.y,4.0)*cloud*.2;
  }
  return float3(cloud*leaf,air,spot);
}
float4 skyCoverAt(float2 p,float owner,float caster,float2 links,float3 color0,float3 color1,out float3 spots) {
  float4 result=float4(1.0,1.0,1.0,0.0);
  spots=float3(0.0);
  if(links.x>0.0) {float3 v=coverAt(p,0,owner,caster);result+=float4((v.x-1.0)*color0,v.y*links.x);spots+=v.z*color0;}
  if(links.y>0.0) {float3 v=coverAt(p,1,owner,caster);result+=float4((v.x-1.0)*color1,v.y*links.y);spots+=v.z*color1;}
  return result;
}
`;

/** Add a static variant; the eight established programs remain byte-identical. */
export function withSkyCover(code: string): string {
  return code
    .replace('half4 main(float2 xy) {', SKY_COVER_SKSL + '\nhalf4 main(float2 xy) {')
    .replace('float3 halo = float3(0.0);', 'float3 halo = float3(0.0);\n  float3 canopySpots=float3(0.0);')
    .replace(
      '    float radius = max(lights[i].z, 0.001);',
      '    float3 spotCover;\n    float4 cover = skyCoverAt(uv,ownerIndex+1.0,float(m.r),coverLinks[i].xy,coverColor0[i],coverColor1[i],spotCover);\n    float radius = max(lights[i].z, 0.001);',
    )
    .replace(
      ' * falloff * receives * (visibility * body + rim)',
      ' * cover.rgb * falloff * receives * (visibility * body + rim)',
    )
    .replace(
      'beamEnergy += lights[i].w * falloff * receives;',
      'beamEnergy += lights[i].w * dot(cover.rgb,float3(0.33333333)) * falloff * receives;',
    )
    .replace(
      '    illumination += colors[i].rgb',
      `    halo += colors[i].rgb * lights[i].w * cover.w * coverLinks[i].z * 0.12 * shaftVisibility * max(receives,1.0-float(m.a));
    canopySpots += colors[i].rgb * lights[i].w * spotCover * falloff * receives * (visibility * body + rim);
    illumination += colors[i].rgb`,
    )
    .replace(' * directions[i].w * post.y', ' * cover.rgb * directions[i].w * post.y')
    .replace(
      '(opening.g * aperture[i].y * 0.13 * depthLift + mote * 0.65)',
      '(opening.g * aperture[i].y * 0.13 * depthLift + mote * 0.65) * cover.rgb',
    )
    .replace(
      '  // Neither shoulder nor post processing may dim self-lit source pixels.',
      `  // Additional direct radiance preserves painted ink/detail and source hue.
  // Highlight capacity limits the added spots, never clips the original art.
  float vignetteWeight=1.0-post.x*smoothstep(0.35,0.85,length((p/sceneSize-.5)*float2(1.0,.8)));
  // Strong sun washes paint out a little, so lit skin turns pale, not orange.
  float3 sunlit=mix(float3(base.rgb),float3(max(base.r,max(base.g,base.b))),.3);
  float3 spotRadiance=sunlit*canopySpots*post.z*vignetteWeight;
  // One common scale preserves the source/albedo hue; skin cannot bleach white.
  float3 room=max(float3(0.0),float3(alpha*.94)-col);
  float3 fits=room/max(spotRadiance,float3(.00001));
  float ratio=1.0/max(.00001,min(fits.r,min(fits.g,fits.b)));
  float shoulder=max(0.0,ratio-.6);
  float response=min(ratio,.6)+shoulder/(1.0+shoulder/.4);
  col+=spotRadiance*(response/ratio);
  // Neither shoulder nor post processing may dim self-lit source pixels.`,
    );
}

const mod = (x: number, y: number) => x - y * Math.floor(x / y);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function hash(x: number, y: number, z: number) {
  const n = mod(mod(x, 251) * 17 + mod(y, 251) * 59 + mod(z, 251) * 113, 251);
  return mod(n * n * 13 + n * 7, 251) / 250;
}
function noise(x: number, y: number, z: number) {
  const ix = Math.floor(x),
    iy = Math.floor(y),
    iz = Math.floor(z),
    s = (v: number) => v * v * (3 - 2 * v),
    fx = s(x - ix),
    fy = s(y - iy),
    fz = s(z - iz);
  return mix(
    mix(
      mix(hash(ix, iy, iz), hash(ix + 1, iy, iz), fx),
      mix(hash(ix, iy + 1, iz), hash(ix + 1, iy + 1, iz), fx),
      fy,
    ),
    mix(
      mix(hash(ix, iy, iz + 1), hash(ix + 1, iy, iz + 1), fx),
      mix(hash(ix, iy + 1, iz + 1), hash(ix + 1, iy + 1, iz + 1), fx),
      fy,
    ),
    fz,
  );
}
export function skyCoverGap(n: number, open: number, bands = 0) {
  if (open <= 0) return 0;
  if (open >= 1) return 1;
  return bands
    ? Math.floor(Math.max(0, Math.min(1, (n - (1 - open)) / 0.18 + 0.5)) * bands + 0.5) / bands
    : Number(n >= 1 - open);
}
/** Mirrors the fixed 4 x 6 SkSL leaf lookup, including stepped edges and shimmer. */
export function canopySpotCoverage(cover: ResolvedSkyCover, x: number, y: number, time = 0, caster = false) {
  const leaf = cover.canopy;
  if (!leaf || leaf.openness <= 0 || leaf.openness >= 1) return 0;
  const phase = time * (leaf.swaySpeed ?? 0.16) * Math.PI * 2,
    slope = Math.max(-0.65, Math.min(0.65, openingSlope(cover.angle))) * 0.5;
  const floorY = leaf.floorY ?? cover.floorY ?? -1;
  x = Math.floor(x) + 0.5;
  y = Math.floor(y) + 0.5;
  const flat = floorY >= 0 && y >= floorY && !caster ? 2.5 : 0.75;
  const px = x - slope * (y + (leaf.height ?? 16)) - Math.sin(phase) * (leaf.sway ?? 1);
  const py = (y - floorY) * flat + floorY - (Math.cos(phase) - 1) * (leaf.sway ?? 1) * 0.35;
  const size = Math.max(1, Math.min(16, leaf.scale)),
    spacing = size * 4,
    seed = leaf.seed ?? 1,
    bands = leaf.bands ?? 4;
  const cellX = Math.floor(px / spacing - 0.5),
    cellY = Math.floor(py / spacing - 0.5),
    clock = time * (leaf.swaySpeed ?? 0.16) * Math.PI * 4;
  const smooth = (a: number, b: number, v: number) => {
    const f = Math.max(0, Math.min(1, (v - a) / (b - a)));
    return f * f * (3 - 2 * f);
  };
  let sum = 0;
  for (let dy = 0; dy <= 1; dy++)
    for (let dx = 0; dx <= 1; dx++) {
      const cx = cellX + dx,
        cy = cellY + dy,
        group = hash(Math.floor(cx * 0.4), Math.floor(cy * 0.4), seed + 43);
      if (hash(cx, cy, seed + 13) > leaf.openness * (0.45 + 0.8 * group)) continue;
      const anchorX = (cx + 0.3 + 0.4 * hash(cx, cy, seed)) * spacing,
        anchorY = (cy + 0.3 + 0.4 * hash(cx, cy, seed + 7)) * spacing;
      if (Math.max(Math.abs(px - anchorX), Math.abs(py - anchorY)) > spacing * 0.7) continue;
      for (let j = 0; j < 6; j++) {
        const z = seed + j * 29,
          h = hash(cx, cy, z + 19),
          radius = size * (j === 0 ? 0.85 + 0.5 * h : 0.25 + 0.8 * h * h),
          spread = size * (j === 0 ? 1 : 3.4);
        const u = (px - anchorX - (hash(cx, cy, z + 23) - 0.5) * spread) / radius,
          v = (py - anchorY - (hash(cx, cy, z + 31) - 0.5) * spread) / radius;
        let k = Math.max(0, 1 - u * u - v * v);
        if (k > 0 && hash(cx, cy, z + 47) < (leaf.shimmer ?? 0.55))
          k *= smooth(
            -0.9,
            0.6,
            Math.sin(clock * (0.75 + 0.5 * hash(cx, cy, z + 59)) + hash(cx, cy, z + 53) * Math.PI * 2),
          );
        sum += k;
      }
    }
  const value = Math.max(0, Math.min(1, sum * 1.25));
  return bands ? Math.floor(value * bands + 0.5) / bands : Number(value >= 0.5);
}
/** Display-space, hue-preserving highlight shoulder for offline comparisons. */
export function canopySpotColor(base: number[], lit: number[], energy: number[], alpha = 1) {
  const peak = Math.max(...base),
    raw = base.map((v, i) => (v + (peak - v) * 0.3) * energy[i]),
    fit = Math.min(...raw.map((v, i) => Math.max(0, alpha * 0.94 - lit[i]) / Math.max(v, 0.00001)));
  const ratio = 1 / Math.max(0.00001, fit),
    k = Math.max(0, ratio - 0.6),
    response = Math.min(ratio, 0.6) + k / (1 + k / 0.4);
  return lit.map((v, i) => v + (raw[i] * response) / ratio);
}
/** Pure reference for contracts/reviews only; no playback pixel scan. */
export function skyCoverSample(
  cover: ResolvedSkyCover,
  x: number,
  y: number,
  time = 0,
  instanceId?: string,
  caster = false,
) {
  x = Math.floor(x) + 0.5;
  y = Math.floor(y) + 0.5;
  const slope = openingSlope(cover.angle),
    c = cover.clouds,
    l = cover.canopy;
  const receives = (list: string[] | undefined) =>
    !list || (instanceId !== undefined && list.includes(instanceId));
  let cloud = 1,
    leaf = 1,
    spot = 0;
  if (c && receives(c.affects) && c.coverage > 0) {
    const q = [
      (x - slope * (y + (c.height ?? 80)) - time * c.speed) / c.scale,
      y / (c.scale * 3),
      ((time * Math.abs(c.speed)) / Math.max(1, c.scale)) * 0.08 + (c.seed ?? 0),
    ];
    const n =
      noise(q[0], q[1], q[2]) * 0.75 + noise(q[0] * 2.03 + 17, q[1] * 2.03 + 17, q[2] * 2.03 + 17) * 0.25;
    cloud = 1 - (c.strength ?? 0.7) * (1 - skyCoverGap(n, 1 - c.coverage, c.bands));
  }
  const p = Math.floor(y) * (l?.area?.width ?? 1) + Math.floor(x);
  const column = Math.floor(x),
    inside =
      !l?.area ||
      l.area.runs.some((start, i, runs) => {
        if (i % 2) return false;
        if (!caster) return p >= start && p < start + runs[i + 1];
        return (column - (start % l.area!.width) + l.area!.width) % l.area!.width < runs[i + 1];
      });
  if (l && receives(l.affects) && inside && l.openness < 1) {
    const gap = canopySpotCoverage(cover, x, y, time, caster);
    leaf = 1 - 0.1 * (l.strength ?? 0.7) * (1 - gap);
    spot = (l.spotGain ?? 14) * (l.strength ?? 0.7) * gap * cloud;
  }
  return { transmission: cloud * leaf, spot };
}
export function skyCoverTransmission(
  cover: ResolvedSkyCover,
  x: number,
  y: number,
  time = 0,
  instanceId?: string,
  caster = false,
) {
  return skyCoverSample(cover, x, y, time, instanceId, caster).transmission;
}
