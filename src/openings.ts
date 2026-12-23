import type {
  OpeningLight,
  PixelSelection,
  ResolvedFrame,
  Scene,
  SceneLight,
  ResolvedLight,
  ReceivingPlane,
} from './types.ts';
import { artDirectionalAt, skyDirection } from './skyCycle.ts';

/** Decoding/packing happens on edits or texture invalidation, never playback. */
export function selectionPixels(shape: PixelSelection): Uint8Array {
  'worklet';
  const pixels = new Uint8Array(shape.width * shape.height);
  for (let i = 0; i < shape.runs.length; i += 2)
    pixels.fill(255, shape.runs[i], shape.runs[i] + shape.runs[i + 1]);
  return pixels;
}
export function selectionFromPixels(
  width: number,
  height: number,
  pixels: ArrayLike<number>,
): PixelSelection {
  const runs: number[] = [];
  for (let i = 0; i < width * height;) {
    if (!pixels[i]) {
      i++;
      continue;
    }
    const start = i++;
    while (i < width * height && pixels[i]) i++;
    runs.push(start, i - start);
  }
  return { width, height, runs };
}
export function selectionBounds(shape: PixelSelection) {
  'worklet';
  let x = shape.width,
    y = shape.height,
    right = 0,
    bottom = 0;
  for (let i = 0; i < shape.runs.length; i += 2) {
    const start = shape.runs[i],
      end = start + shape.runs[i + 1] - 1;
    y = Math.min(y, Math.floor(start / shape.width));
    bottom = Math.max(bottom, Math.floor(end / shape.width) + 1);
    if (Math.floor(start / shape.width) !== Math.floor(end / shape.width)) {
      x = 0;
      right = shape.width;
    } else {
      x = Math.min(x, start % shape.width);
      right = Math.max(right, (end % shape.width) + 1);
    }
  }
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

// Immutable authoring shapes are scanned once, never on animation/dust frames.
const footprintCache = new WeakMap<
  PixelSelection,
  { bounds: ReturnType<typeof selectionBounds>; area: number; x: number; y: number }
>();
type Footprint = { x: number; y: number; halfWidth: number; halfHeight: number; area: number };
const projectedFootprints = new WeakMap<
  OpeningLight,
  { key: string; shape: PixelSelection; value: Footprint[] }
>();
const noFootprints: Footprint[] = [];
function selectionStats(shape: PixelSelection) {
  let stats = footprintCache.get(shape);
  if (!stats) {
    let area = 0,
      x = 0,
      y = 0;
    for (let i = 0; i < shape.runs.length; i += 2)
      for (let p = shape.runs[i]; p < shape.runs[i] + shape.runs[i + 1]; p++) {
        area++;
        x += (p % shape.width) + 0.5;
        y += Math.floor(p / shape.width) + 0.5;
      }
    stats = { bounds: selectionBounds(shape), area, x: x / Math.max(1, area), y: y / Math.max(1, area) };
    footprintCache.set(shape, stats);
  }
  return stats;
}
export function openingSlope(angle = 270) {
  'worklet';
  const radians = (angle * Math.PI) / 180;
  // At 07/17 the shared 42-degree sky sweep reads as a 35-degree shaft lean.
  return Math.max(-2.5, Math.min(2.5, (0.82 * Math.cos(radians)) / Math.min(-0.2, Math.sin(radians))));
}
/** Once per direction change, shared by the projection pass and bounce. */
export function openingProjection(light: Pick<ResolvedLight, 'angle' | 'elevation' | 'opening'>) {
  'worklet';
  const window = light.opening?.kind === 'window',
    side = light.opening?.wall === 'right' ? -1 : 1;
  const cot = 1 / Math.tan((Math.max(8, Math.min(89, light.elevation ?? 45)) * Math.PI) / 180);
  const roofSlope = openingSlope(light.angle),
    incidence = Math.max(0, Math.min(1, (roofSlope * side) / 0.45));
  const direct = incidence * incidence * (3 - 2 * incidence);
  return {
    window,
    side,
    slope: window ? side * cot : roofSlope,
    stretch: window ? 1 : 1 + Math.min(1.5, Math.max(0, cot - 1.5) * 0.24),
    // Default intensity 1.56 gives ~70% of the former .22 * intensity 6 patch.
    strength: window ? 0.6 * direct : 1,
    cot,
  };
}
export function openingLanding(
  plane: ReceivingPlane,
  projection: ReturnType<typeof openingProjection>,
  sourceHeight = 0,
) {
  'worklet';
  // Travel first reaches the seam, then continues up shelf fronts/back wall.
  // No seam means the previous floor-only receiving model.
  const travel = Math.min(120, Math.max(0, projection.cot - 1.5) * 18),
    toSeam = Math.max(0, plane.y - (plane.wallY ?? plane.y));
  const lift = plane.wallY === undefined ? 0 : Math.min(travel, toSeam) + Math.max(0, travel - toSeam) * 0.7;
  const y = plane.y - lift,
    depth = plane.depth ?? 0.45,
    wallRise = Math.max(0, (plane.wallY ?? y) - y);
  const wallMix = projection.window ? 0 : Math.min(1, wallRise / Math.max(12, sourceHeight * 0.75));
  // A vertical receiver approaches the source's real height, rather than
  // retaining the floor's foreshortening. Zero wallMix is the old floor path.
  const wallDepth = depth + (1 - depth) * wallMix;
  const wallSpan = wallRise / wallDepth,
    wallRows = Math.min(sourceHeight, wallSpan);
  const height = wallRows * wallDepth + Math.max(0, sourceHeight - wallRows) * depth;
  return { y, depth, wallMix, wallDepth, wallY: plane.wallY ?? y, height };
}
export function openingFootprints(light: ResolvedFrame['lights'][number]) {
  const opening = light.opening;
  if (!opening || (opening.bounce ?? 0) <= 0) return noFootprints;
  const geometry = [
    light.angle,
    light.elevation,
    opening.kind,
    opening.wall,
    ...opening.planes.flatMap((plane) => [plane.y, plane.depth ?? 0.45, plane.wallY]),
  ].join(':');
  const cached = projectedFootprints.get(opening);
  if (cached?.key === geometry && cached.shape === opening.shape) return cached.value;
  const shape = opening.shape;
  const stats = selectionStats(shape);
  const projection = openingProjection(light),
    { slope, stretch } = projection,
    b = stats.bounds;
  const value = opening.planes.map((plane) => {
    const landing = openingLanding(plane, projection, b.height),
      depth = landing.depth;
    const center = b.x + b.width / 2,
      edge = projection.side > 0 ? b.x + b.width : b.x;
    const rows = b.y + b.height - stats.y,
      wallRows = Math.min(rows, Math.max(0, landing.wallY - landing.y) / landing.wallDepth);
    const y = projection.window
      ? landing.y + (edge - stats.x) * projection.side * depth
      : landing.y + wallRows * landing.wallDepth + (rows - wallRows) * depth;
    const traceY = landing.wallMix > 0 ? Math.min(y, landing.wallY) : landing.y;
    const widthScale = landing.wallMix > 0 ? 1 : stretch;
    const x = center + (stats.x - center) * widthScale + slope * (traceY - stats.y);
    const halfWidth = (b.width * widthScale + Math.abs(slope) * b.height) / 2,
      halfHeight = (projection.window ? b.width * depth : landing.height) / 2;
    const clippedX =
      Math.max(0, Math.min(shape.width, x + halfWidth) - Math.max(0, x - halfWidth)) /
      Math.max(1, halfWidth * 2);
    const clippedY =
      Math.max(0, Math.min(shape.height, y + halfHeight) - Math.max(0, y - halfHeight)) /
      Math.max(1, halfHeight * 2);
    const wallWeight = 1 - 0.5 * landing.wallMix;
    return {
      x: Math.max(0, Math.min(shape.width, x)),
      y: Math.max(0, Math.min(shape.height, y)),
      halfWidth,
      halfHeight,
      area:
        stats.area *
        (projection.window
          ? depth * Math.abs(slope)
          : (landing.height / Math.max(1, b.height)) * widthScale) *
        clippedX *
        clippedY *
        projection.strength *
        wallWeight,
    };
  });
  projectedFootprints.set(opening, { key: geometry, shape, value });
  return value;
}

/** A light's immutable shape gets an identity once. No RLE serialization or
 * shape pixel walking in the per-frame React/lighting path. */
const shapeIds = new WeakMap<PixelSelection, number>();
let nextShape = 0;
export function openingShapeKey(frame: ResolvedFrame): string {
  return (
    frame.width +
    ':' +
    frame.height +
    ':' +
    frame.lights
      .filter((light) => light.opening)
      .map((light) => {
        const shape = light.opening!.shape;
        if (!shapeIds.has(shape)) shapeIds.set(shape, ++nextShape);
        return light.id + ':' + shapeIds.get(shape);
      })
      .join(',')
  );
}
export function openingAtlas(frame: ResolvedFrame): { width: number; height: number; pixels: Uint8Array } {
  'worklet';
  const openings = frame.lights.filter((light) => light.opening);
  const height = frame.height * Math.max(1, openings.length),
    pixels = new Uint8Array(frame.width * height * 4);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  openings.forEach((light, slot) => {
    const shape = light.opening!.shape;
    for (let i = 0; i < shape.runs.length; i += 2)
      for (let p = shape.runs[i]; p < shape.runs[i] + shape.runs[i + 1]; p++)
        pixels[(slot * frame.width * frame.height + p) * 4] = 255;
    // Stable per-pane variation is prepared once, alongside shape upload.
    const selected = selectionPixels(shape),
      seen = new Uint8Array(selected.length);
    for (let seed = 0; seed < selected.length; seed++)
      if (selected[seed] && !seen[seed]) {
        const queue = [seed],
          value = (Math.imul(seed + 17, 1103515245) >>> 16) & 255;
        seen[seed] = 1;
        for (let head = 0; head < queue.length; head++) {
          const p = queue[head];
          pixels[(slot * frame.width * frame.height + p) * 4 + 1] = value;
          const neighbors = [
            p % frame.width ? p - 1 : -1,
            p % frame.width < frame.width - 1 ? p + 1 : -1,
            p - frame.width,
            p + frame.width,
          ];
          for (const q of neighbors)
            if (q >= 0 && q < selected.length && selected[q] && !seen[q]) {
              seen[q] = 1;
              queue.push(q);
            }
        }
      }
  });
  return { width: frame.width, height, pixels };
}

/** Geometry-only key; dust clock and lighting intensity never invalidate it. */
export function openingGeometryKey(frame: ResolvedFrame): string {
  return JSON.stringify(
    frame.lights
      .filter((light) => light.opening)
      .map((light) => [
        light.id,
        light.angle,
        light.elevation,
        light.softness,
        light.opening!.kind,
        light.opening!.wall,
        light.opening!.planes,
      ]),
  );
}

/** Scene-resolution GPU projection. R=patch, G=shaft, B=sky selection, A=1.
 * The bounded scan runs only when the opening/direction/planes change; display
 * pixels do not raymarch. Dust is evaluated separately in the display shader. */
export const OPENING_SKSL = `
uniform shader source;
uniform float2 sceneSize;
uniform float slot;
uniform float4 bounds;
uniform float slope;
uniform float softness;
uniform float4 planes;
uniform float planeCount;
uniform float4 projection; // window, side, direct strength, roof stretch
uniform float4 wall0; // seam, vertical depth, wall mix, projected height
uniform float4 wall1;
float shape(float2 p) {
  if (p.x < 0.0 || p.y < 0.0 || p.x >= sceneSize.x || p.y >= sceneSize.y) return 0.0;
  return source.eval(floor(p) + float2(0.5, slot * sceneSize.y + 0.5)).r;
}
float softShape(float2 p) {
  float value = shape(p);
  if (softness >= 0.01) value = (value * 2.0 + shape(p + float2(softness, 0.0)) + shape(p - float2(softness, 0.0))
    + shape(p + float2(0.0, softness)) + shape(p - float2(0.0, softness))) / 6.0;
  return value * (0.85 + 0.15 * source.eval(floor(p) + float2(0.5, slot * sceneSize.y + 0.5)).g);
}
float hash(float2 p) { return fract(sin(dot(p, float2(127.1,311.7))) * 43758.5453); }
half4 main(float2 xy) {
  float2 p = xy - float2(0.0, slot * sceneSize.y);
  float lastPlane = max(planes.x, planeCount > 1.5 ? planes.z : planes.x);
  if (projection.x > 0.5) {
    float edge = projection.y > 0.0 ? bounds.x + bounds.z : bounds.x;
    float travel = (p.x - edge) * projection.y;
    float shaft = 0.0;
    if (projection.z > 0.0 && travel >= 0.0 && p.y <= lastPlane + 1.0) {
      // Scan narrow source columns rather than normalizing by a tall window.
      for (int j = 0; j < 128; j++) {
        float sx = bounds.x + (float(j) + 0.5) * max(1.0,bounds.z / 128.0);
        if (sx >= bounds.x + bounds.z) break;
        shaft += softShape(float2(sx,p.y - (p.x-sx)/slope));
      }
      // The CPU caches mean selected pane width. Empty columns and a tall,
      // sparse perspective window no longer attenuate otherwise identical glass.
      // Apply incidence after the density shoulder, so a dense pane cannot
      // hold peak brightness through the late-morning fade.
      shaft = min(0.3,shaft / projection.w * 0.6) * (projection.z / 0.6);
      shaft *= 1.0 - smoothstep(lastPlane-4.0,lastPlane+1.0,p.y);
    }
    float patch = 0.0;
    if (projection.z > 0.0 && travel >= 0.0) {
      for (int j = 0; j < 2; j++) {
        if (float(j) >= planeCount) break;
        float line = j == 0 ? planes.x : planes.z;
        float depth = max(0.05,j == 0 ? planes.y : planes.w);
        float sx = edge - projection.y * (p.y-line)/depth;
        float sy = line - (p.x-sx)/slope;
        if(p.y>=line && p.y<=line+bounds.z*depth)
          patch=max(patch,softShape(float2(sx,sy))*projection.z);
      }
    }
    // Diffuse sky is deliberately shapeless and local, even on the unlit side.
    float dy=max(0.0,abs(p.y-(bounds.y+bounds.w*0.5))-bounds.w*0.5);
    float glow=travel>=0.0?0.025*exp(-travel/7.0-dy*dy/32.0):0.0;
    return half4(patch,shaft+glow,shape(p),1.0);
  }
  float shaft = 0.0;
  float shaftEnd=max(planes.x+(wall0.z>0.0?wall0.w:0.0),planeCount>1.5?planes.z+(wall1.z>0.0?wall1.w:0.0):0.0);
  if (p.y >= bounds.y && p.y <= shaftEnd) {
    // Scan every source row, up to 128 scene pixels. Typical roof openings are
    // shallow; terminating at their bounding box avoids scanning empty walls.
    for (int j = 0; j < 128; j++) {
      float sy = bounds.y + (float(j) + 0.5) * max(1.0, bounds.w / 128.0);
      if (sy >= bounds.y + bounds.w || sy > p.y) break;
      float sx = p.x - slope * (p.y - sy);
      float aperture = softShape(float2(sx, sy));
      shaft += aperture;
    }
    shaft = pow(clamp(shaft / max(1.0, min(128.0,bounds.w) * 0.5), 0.0, 1.0), 1.5);
  }
  float patch = 0.0;
  for (int j = 0; j < 2; j++) {
    if (float(j) >= planeCount) break;
    float line = j == 0 ? planes.x : planes.z;
    float depth = max(0.05, j == 0 ? planes.y : planes.w);
    float4 wall = j == 0 ? wall0 : wall1;
    if(wall.z>0.0) {
      if(p.y>=line && p.y<line+wall.w) {
        float onWall=1.0-smoothstep(wall.x-2.0,wall.x+2.0,p.y);
        float rows=min(p.y-line,max(0.0,wall.x-line))/wall.y+max(0.0,p.y-wall.x)/depth;
        float sy=bounds.y+bounds.w-rows;
        // Follow the ray at this wall height, without the floor's horizontal
        // stretch. This pattern cannot escape the shaft that transports it.
        float sx=p.x-slope*(min(p.y,wall.x)-sy);
        float blur=max(1.2,softness);
        float aperture=(softShape(float2(sx,sy))*2.0+softShape(float2(sx-blur,sy))+softShape(float2(sx+blur,sy))
          +softShape(float2(sx,sy-blur))+softShape(float2(sx,sy+blur)))/6.0;
        float feather=min(5.0,max(1.5,wall.w*.2));
        float edge=smoothstep(line,line+feather,p.y)*(1.0-smoothstep(line+wall.w-feather,line+wall.w,p.y));
        float value=min(aperture,shaft)*edge*(1.0-0.5*wall.z*onWall);
        patch=max(patch,value);
      }
      continue;
    }
    float sy = bounds.y + bounds.w - (p.y - line) / depth;
    if (p.y >= line && sy >= bounds.y && sy < bounds.y + bounds.w) {
      float center = bounds.x + bounds.z * 0.5;
      float sx = center + (p.x - center - slope * (line - sy)) / projection.w;
      patch = max(patch, softShape(float2(sx, sy)) * (0.9 + 0.1 * hash(floor(float2(sx, sy) / 4.0))));
    }
  }
  return half4(patch, shaft, shape(p), 1.0);
}`;

export function openingPassLayout(frame: ResolvedFrame, cachedBounds?: ReturnType<typeof selectionBounds>[]) {
  'worklet';
  return frame.lights
    .filter((light) => light.opening)
    .map((light, slot) => {
      const opening = light.opening!,
        bounds = cachedBounds?.[slot] ?? selectionBounds(opening.shape);
      // A side-view floor foreshortens horizontal travel; the authored source
      // angle still controls its sign and the patch slides continuously.
      const projection = openingProjection(light),
        slope = projection.slope;
      const planes = opening.planes.map((plane) => openingLanding(plane, projection, bounds.height));
      // This layout only runs on projection-cache misses. Sum RLE lengths here
      // so the native worklet never closes over the CPU WeakMap footprint cache.
      let meanGlassWidth = 1;
      if (projection.window) {
        let area = 0;
        for (let i = 1; i < opening.shape.runs.length; i += 2) area += opening.shape.runs[i];
        meanGlassWidth = Math.max(1, area / Math.max(1, bounds.height));
      }
      const wallUniform = (index: number) => {
        const plane = planes[index];
        return plane ? [plane.wallY, plane.wallDepth, plane.wallMix, plane.height] : [0, 1, 0, 0];
      };
      return {
        rect: [0, slot * frame.height, frame.width, frame.height],
        uniforms: [
          frame.width,
          frame.height,
          slot,
          bounds.x,
          bounds.y,
          bounds.width,
          bounds.height,
          slope,
          projection.window ? Math.max(1.5, light.softness * 3) : light.softness * 2,
          planes[0]?.y ?? frame.height - 30,
          planes[0]?.depth ?? 0.45,
          planes[1]?.y ?? 0,
          planes[1]?.depth ?? 0.45,
          opening.planes.length,
          projection.window ? 1 : 0,
          projection.side,
          projection.strength,
          projection.window ? meanGlassWidth : projection.stretch,
          ...wallUniform(0),
          ...wallUniform(1),
        ],
      };
    });
}

/** Follow evaluated sky sources, including artist-authored references. Opening
 * lights do not require those sources to illuminate the whole backdrop. */
export function sceneSkyLight(scene: Scene, hour: number) {
  const authored = scene.lights.filter(
    (source) => source.type === 'directional' && (source.cycle === 'sun' || source.cycle === 'moon'),
  );
  const defaults: SceneLight[] = [
    {
      id: 'sun',
      type: 'directional',
      angle: 270,
      elevation: 45,
      color: '#ffe0a0',
      intensity: 1,
      softness: 0.4,
      cycle: 'sun',
    },
    {
      id: 'moon',
      type: 'directional',
      angle: 270,
      elevation: 45,
      color: '#aac8ff',
      intensity: 0.3,
      softness: 0.4,
      cycle: 'moon',
    },
  ];
  const sources = (authored.length ? authored : defaults).filter((source) => source.enabled !== false);
  const evaluated = sources
    .map((source) => {
      const reference = artDirectionalAt(source, hour);
      let schedule = 1;
      if (source.time && source.time !== 'always') {
        const clock = (((hour - (source.time === 'day' ? 6 : 18)) % 24) + 24) % 24;
        schedule = clock > 0 && clock < 12 ? Math.sin((clock * Math.PI) / 12) : 0;
      }
      return { ...reference, cycle: source.cycle, intensity: reference.intensity * schedule };
    })
    .filter((source) => source.intensity > 0);
  if (!evaluated.length) return null;
  const total = evaluated.reduce((sum, source) => sum + source.intensity, 0);
  const channels = [1, 3, 5].map((offset) =>
    Math.round(
      evaluated.reduce(
        (sum, source) =>
          sum + (parseInt(source.color.slice(offset, offset + 2), 16) * source.intensity) / total,
        0,
      ),
    ),
  );
  const weightedAngle = (cycle: 'sun' | 'moon') => {
    const group = evaluated.filter((source) => source.cycle === cycle),
      sum = group.reduce((n, source) => n + source.intensity, 0);
    return sum ? group.reduce((n, source) => n + (source.angle * source.intensity) / sum, 0) : undefined;
  };
  // Keep both reference directions even when a source's radiance is zero.
  const sun = sources.find((source) => source.cycle === 'sun'),
    moon = sources.find((source) => source.cycle === 'moon');
  const angle =
    sun && moon
      ? skyDirection(hour, artDirectionalAt(sun, hour).angle, artDirectionalAt(moon, hour).angle)
      : (weightedAngle(sun ? 'sun' : 'moon') ?? 270);
  return {
    angle,
    elevation: evaluated.reduce((sum, source) => sum + (source.elevation * source.intensity) / total, 0),
    intensity: total,
    color: '#' + channels.map((channel) => channel.toString(16).padStart(2, '0')).join(''),
  };
}

export function openingSky(
  scene: Scene,
  light: SceneLight,
  hour: number,
  _legacyEvaluate?: (
    light: SceneLight,
    hour: number,
  ) => { angle: number; elevation: number; intensity: number; color: string },
  sharedSky?: ReturnType<typeof sceneSkyLight>,
) {
  const opening = light.opening as OpeningLight;
  if (opening.followSky === false)
    return {
      angle: light.angle ?? 270,
      elevation: light.elevation ?? 45,
      intensity: light.intensity,
      color: light.color,
    };
  const sky = sharedSky === undefined ? sceneSkyLight(scene, hour) : sharedSky;
  if (!sky) return { angle: light.angle ?? 270, elevation: 1, intensity: 0, color: light.color };
  return {
    ...sky,
    angle: light.angle ?? sky.angle,
    intensity: light.intensity * sky.intensity,
    color: opening.colorOverride ? light.color : sky.color,
  };
}
