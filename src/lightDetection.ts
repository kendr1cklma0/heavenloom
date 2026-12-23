import type { Rect, SpriteAsset, SpriteFrame } from './types.ts';

export interface PixelImage {
  width: number;
  height: number;
  data: Uint8Array;
}
export interface LightCandidate {
  id: string;
  frameIndex: number;
  /** Source-space pixel center, before trim, placement, scale or flip. */
  x: number;
  y: number;
  color: string;
  area: number;
  score: number;
  bounds: Rect;
}
export interface LightObservation {
  x: number;
  y: number;
  enabled: boolean;
  confidence: number;
}
export interface DetectionOptions {
  frameIndex?: number;
  sensitivity?: number;
  conservative?: boolean;
}
export interface TrackingOptions {
  searchRadius?: number;
}

const MAX_FRAME_PIXELS = 4_194_304;
const MAX_TRACK_PIXELS = 16_777_216;
const MAX_TRACK_FRAMES = 256;
const MAX_CANDIDATES = 32;
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
const fail = (message: string): never => {
  throw new Error('Heavenloom: ' + message);
};
interface Plane {
  width: number;
  height: number;
  frame: SpriteFrame;
  rgba: Uint8Array;
  brightness: Float32Array;
  integral: Float64Array;
}
interface Region extends LightCandidate {
  mean: [number, number, number];
}

function planeFor(
  asset: SpriteAsset,
  images: Readonly<Record<string, PixelImage>>,
  frameIndex: number,
): Plane {
  const frame = asset.frames[frameIndex];
  if (!frame) fail('detection frame does not exist.');
  const image = images[frame.image];
  if (
    !image ||
    !Number.isSafeInteger(image.width) ||
    !Number.isSafeInteger(image.height) ||
    image.width <= 0 ||
    image.height <= 0 ||
    image.data.length !== image.width * image.height * 4
  )
    fail(`cannot read image pixels for “${frame.image}”.`);
  const { x, y, width, height } = frame.rect;
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > image.width ||
    y + height > image.height
  )
    fail('detection frame extends beyond its image.');
  if (width * height > MAX_FRAME_PIXELS) fail('detection frames are limited to 4 million pixels.');
  const rgba = new Uint8Array(width * height * 4),
    brightness = new Float32Array(width * height);
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let row = 0; row < height; row++) {
    rgba.set(
      image.data.subarray(((y + row) * image.width + x) * 4, ((y + row) * image.width + x + width) * 4),
      row * width * 4,
    );
    let sum = 0;
    for (let column = 0; column < width; column++) {
      const i = row * width + column,
        p = i * 4;
      if (rgba[p + 3] >= 128) {
        const r = rgba[p] / 255,
          g = rgba[p + 1] / 255,
          b = rgba[p + 2] / 255;
        // Value preserves saturated blue/red emitters that have low luma.
        brightness[i] = Math.max(0.2126 * r + 0.7152 * g + 0.0722 * b, Math.max(r, g, b) * 0.78);
      }
      sum += brightness[i];
      integral[(row + 1) * (width + 1) + column + 1] = integral[row * (width + 1) + column + 1] + sum;
    }
  }
  return { width, height, frame, rgba, brightness, integral };
}

function sumRect(plane: Plane, x: number, y: number, right: number, bottom: number): number {
  const stride = plane.width + 1,
    a = plane.integral;
  return a[bottom * stride + right] - a[y * stride + right] - a[bottom * stride + x] + a[y * stride + x];
}

function regionsFor(plane: Plane, frameIndex: number, sensitivity: number, tracking = false): Region[] {
  const { width, height, brightness, rgba, frame } = plane;
  const threshold = 0.86 - 0.3 * sensitivity;
  const visited = new Uint8Array(width * height),
    queue = new Int32Array(width * height);
  const results: Region[] = [];
  for (let start = 0; start < brightness.length; start++) {
    if (visited[start] || brightness[start] < threshold) continue;
    let head = 0,
      tail = 1,
      minX = start % width,
      maxX = minX,
      minY = Math.floor(start / width),
      maxY = minY;
    let weightedX = 0,
      weightedY = 0,
      weight = 0,
      totalBrightness = 0,
      r = 0,
      g = 0,
      b = 0;
    visited[start] = 1;
    queue[0] = start;
    while (head < tail) {
      const i = queue[head++],
        x = i % width,
        y = Math.floor(i / width),
        p = i * 4,
        w = brightness[i] ** 2;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      weightedX += (x + 0.5) * w;
      weightedY += (y + 0.5) * w;
      weight += w;
      totalBrightness += brightness[i];
      r += rgba[p] * w;
      g += rgba[p + 1] * w;
      b += rgba[p + 2] * w;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx,
            ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const next = ny * width + nx;
          if (!visited[next] && brightness[next] >= threshold) {
            visited[next] = 1;
            queue[tail++] = next;
          }
        }
    }
    const area = tail;
    if (area < (tracking || sensitivity > 0.8 ? 1 : 2)) continue;
    const padding = clamp(Math.ceil(Math.sqrt(area)), 3, 10);
    const left = Math.max(0, minX - padding),
      top = Math.max(0, minY - padding);
    const right = Math.min(width, maxX + padding + 1),
      bottom = Math.min(height, maxY + padding + 1);
    const surroundingArea = (right - left) * (bottom - top) - area;
    const surroundings =
      surroundingArea > 0
        ? (sumRect(plane, left, top, right, bottom) - totalBrightness) / surroundingArea
        : totalBrightness / area;
    const contrast = totalBrightness / area - surroundings;
    if (contrast < (tracking ? 0.035 : 0.18 - sensitivity * 0.12)) continue;
    const cx = weightedX / weight,
      cy = weightedY / weight;
    // A centroid can fall into a dark hole. Snap it onto a detected pixel.
    let chosen = queue[0],
      distance = Infinity;
    for (let i = 0; i < tail; i++) {
      const pixel = queue[i],
        d = ((pixel % width) + 0.5 - cx) ** 2 + (Math.floor(pixel / width) + 0.5 - cy) ** 2;
      if (d < distance) {
        chosen = pixel;
        distance = d;
      }
    }
    const mean: [number, number, number] = [r / weight, g / weight, b / weight];
    const hex = '#' + mean.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('');
    const bounds = {
      x: frame.trim.x + minX,
      y: frame.trim.y + minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    };
    results.push({
      id: `f${frameIndex}-${bounds.x}-${bounds.y}-${bounds.width}-${bounds.height}`,
      frameIndex,
      x: frame.trim.x + (chosen % width) + 0.5,
      y: frame.trim.y + Math.floor(chosen / width) + 0.5,
      color: hex,
      area,
      score: clamp(
        (totalBrightness / area) * 0.45 + contrast * 0.45 + Math.min(1, Math.log2(area + 1) / 8) * 0.1,
        0,
        1,
      ),
      bounds,
      mean,
    });
  }
  return results.sort((a, b) => b.score - a.score || b.area - a.area || a.y - b.y || a.x - b.x);
}

/** Source candidates; automatic creation can request conservative paint/shape checks. */
export function detectLightCandidates(
  asset: SpriteAsset,
  images: Readonly<Record<string, PixelImage>>,
  options: DetectionOptions = {},
): LightCandidate[] {
  const frameIndex = options.frameIndex ?? 0,
    sensitivity = options.sensitivity ?? 0.5;
  if (!Number.isSafeInteger(frameIndex) || frameIndex < 0) fail('invalid detection frame index.');
  if (!Number.isFinite(sensitivity) || sensitivity < 0 || sensitivity > 1)
    fail('detection sensitivity must be between 0 and 1.');
  const regions = regionsFor(planeFor(asset, images, frameIndex), frameIndex, sensitivity);
  const selected: LightCandidate[] = [];
  for (const { mean: _mean, ...candidate } of regions) {
    if (options.conservative) {
      // Automatic creation needs a substantial luminous patch. Long amber paper
      // strips and squat beige lids/grain highlights have bright paint too, but
      // lack the compact emitter or pale vertical-pane silhouette of a light.
      const aspect = candidate.bounds.width / candidate.bounds.height;
      const palePane =
        _mean[1] / Math.max(1, _mean[0]) >= 0.77 &&
        _mean[2] / Math.max(1, _mean[0]) >= 0.4 &&
        aspect >= 0.2 &&
        aspect < 0.65 &&
        candidate.bounds.height >= 8;
      const redEmitter = _mean[0] > _mean[1] * 1.6 && _mean[0] > _mean[2] * 2;
      const compact = aspect >= (redEmitter ? 0.45 : 0.65) && aspect <= 1.5;
      if (candidate.area < 32 || (!compact && !palePane)) continue;
    }
    if (selected.some((other) => Math.hypot(candidate.x - other.x, candidate.y - other.y) < 3)) continue;
    selected.push(candidate);
    if (selected.length === MAX_CANDIDATES) break;
  }
  return selected;
}

function rgb(color: string): [number, number, number] {
  if (!/^#[\da-f]{6}$/i.test(color)) fail('invalid light-source color.');
  return [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16)) as [number, number, number];
}
function chromaDifference(a: readonly number[], b: readonly number[]): number {
  const am = Math.max(...a, 1),
    bm = Math.max(...b, 1);
  return a.reduce((sum, channel, i) => sum + Math.abs(channel / am - b[i] / bm), 0) / 3;
}
function sample(plane: Plane, x: number, y: number): [number, number, number, number] {
  const sx = Math.floor(x - plane.frame.trim.x),
    sy = Math.floor(y - plane.frame.trim.y);
  if (sx < 0 || sy < 0 || sx >= plane.width || sy >= plane.height) return [0, 0, 0, 0];
  const p = (sy * plane.width + sx) * 4,
    alpha = plane.rgba[p + 3] / 255;
  return [plane.rgba[p] * alpha, plane.rgba[p + 1] * alpha, plane.rgba[p + 2] * alpha, plane.rgba[p + 3]];
}
function patchSimilarity(a: Plane, ax: number, ay: number, b: Plane, bx: number, by: number): number {
  let difference = 0,
    weight = 0;
  for (let y = -3; y <= 3; y++)
    for (let x = -3; x <= 3; x++) {
      const p = sample(a, ax + x, ay + y),
        q = sample(b, bx + x, by + y);
      if (p[3] === 0 && q[3] === 0) continue;
      const w = x * x + y * y <= 4 ? 2 : 1;
      for (let c = 0; c < 4; c++) difference += (Math.abs(p[c] - q[c]) / 255) * w;
      weight += 4 * w;
    }
  return weight ? 1 - difference / weight : 0;
}

/** Bake observations once while authoring; runtime plays these saved anchors. */
export function trackLightCandidate(
  asset: SpriteAsset,
  images: Readonly<Record<string, PixelImage>>,
  candidate: LightCandidate,
  options: TrackingOptions = {},
): LightObservation[] {
  if (
    !Number.isSafeInteger(candidate.frameIndex) ||
    candidate.frameIndex < 0 ||
    candidate.frameIndex >= asset.frames.length ||
    ![candidate.x, candidate.y, candidate.area].every(Number.isFinite) ||
    candidate.area <= 0
  )
    fail('invalid light source for tracking.');
  if (
    asset.frames.length > MAX_TRACK_FRAMES ||
    asset.frames.reduce((sum, frame) => sum + frame.rect.width * frame.rect.height, 0) > MAX_TRACK_PIXELS
  )
    fail('tracked animations are limited to 256 frames and 16 million pixels.');
  const radius = options.searchRadius ?? clamp(Math.ceil(Math.sqrt(candidate.area)), 4, 12);
  if (!Number.isFinite(radius) || radius < 1 || radius > 32)
    fail('tracking search radius must be between 1 and 32 pixels.');
  const seedPlane = planeFor(asset, images, candidate.frameIndex),
    seedColor = rgb(candidate.color);
  if (sample(seedPlane, candidate.x, candidate.y)[3] < 128) fail('light source is not on a visible pixel.');
  const result: LightObservation[] = asset.frames.map(() => ({
    x: candidate.x,
    y: candidate.y,
    enabled: false,
    confidence: 0,
  }));
  result[candidate.frameIndex] = { x: candidate.x, y: candidate.y, enabled: true, confidence: 1 };
  if (asset.frames.length === 1) return result;
  // Nearby competing sources provide exclusion points when the selected one
  // disappears. We prefer a disabled frame to hopping to a known neighbor.
  const competitors = regionsFor(seedPlane, candidate.frameIndex, 0.7, true).filter(
    (region) =>
      Math.hypot(region.x - candidate.x, region.y - candidate.y) > 2 &&
      Math.hypot(region.x - candidate.x, region.y - candidate.y) <= radius * 2,
  );
  for (const direction of [1, -1]) {
    let last = candidate,
      lastPlane = seedPlane,
      movement = 0;
    // Stream frames: keep the seed and most recent match, never an entire
    // uncompressed animation in memory while the editor is tracking.
    for (
      let index = candidate.frameIndex + direction;
      index >= 0 && index < asset.frames.length;
      index += direction
    ) {
      const plane = planeFor(asset, images, index),
        motionLimit = Math.min(radius, Math.max(2, Math.sqrt(candidate.area) * 0.6, movement * 2 + 1));
      const choices = regionsFor(plane, index, 0.7, true)
        .flatMap((region) => {
          const distance = Math.hypot(region.x - last.x, region.y - last.y);
          if (distance > motionLimit) return [];
          if (
            competitors.some(
              (other) =>
                Math.hypot(region.x - other.x, region.y - other.y) < 1.6 &&
                Math.hypot(region.x - other.x, region.y - other.y) + 0.5 < distance,
            )
          )
            return [];
          const chroma = chromaDifference(seedColor, region.mean),
            area = Math.min(candidate.area, region.area) / Math.max(candidate.area, region.area);
          if (chroma > 0.28 || area < 0.15) return [];
          const patch =
            0.65 * patchSimilarity(lastPlane, last.x, last.y, plane, region.x, region.y) +
            0.35 * patchSimilarity(seedPlane, candidate.x, candidate.y, plane, region.x, region.y);
          if (patch < 0.48) return [];
          const confidence = clamp(
            0.4 * (1 - chroma / 0.35) + 0.4 * patch + 0.2 * Math.sqrt(area) - (0.15 * distance) / radius,
            0,
            1,
          );
          return [{ region, confidence, distance }];
        })
        .sort((a, b) => b.confidence - a.confidence || a.distance - b.distance);
      const best = choices[0],
        ambiguous = choices.length > 1 && choices[1].confidence > best.confidence - 0.075;
      if (!best || best.confidence < 0.62 || ambiguous) {
        result[index] = {
          x: last.x,
          y: last.y,
          enabled: false,
          confidence: ambiguous ? Math.min(0.49, best.confidence) : Math.min(0.49, best?.confidence ?? 0),
        };
        continue;
      }
      result[index] = { x: best.region.x, y: best.region.y, enabled: true, confidence: best.confidence };
      movement = Math.hypot(best.region.x - last.x, best.region.y - last.y);
      last = best.region;
      lastPlane = plane;
    }
  }
  return result;
}
