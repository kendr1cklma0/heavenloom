import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectLightCandidates,
  trackLightCandidate,
  type PixelImage,
  type SpriteAsset,
} from '../src/index.ts';

type Block = { x: number; y: number; width?: number; height?: number; color?: number[] };
function fixture(frames: Block[][], width = 24, height = 16) {
  const image: PixelImage = {
    width: width * frames.length,
    height,
    data: new Uint8Array(width * frames.length * height * 4),
  };
  for (let frame = 0; frame < frames.length; frame++) {
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        image.data.set([14, 15, 18, 255], (y * image.width + frame * width + x) * 4);
      }
    for (const block of frames[frame])
      for (let y = 0; y < (block.height ?? 2); y++)
        for (let x = 0; x < (block.width ?? 2); x++) {
          image.data.set(
            block.color ?? [255, 210, 50, 255],
            ((block.y + y) * image.width + frame * width + block.x + x) * 4,
          );
        }
  }
  const asset: SpriteAsset = {
    sourceSize: { width, height },
    pivot: { x: width / 2, y: height },
    frames: frames.map((_, i) => ({
      image: 'sheet',
      rect: { x: width * i, y: 0, width, height },
      trim: { x: 0, y: 0 },
      durationMs: 100,
    })),
  };
  return { asset, images: { sheet: image } };
}

test('detection finds contrasted warm and cool clusters deterministically, not hidden RGB or uniform white', () => {
  const f = fixture([
    [
      { x: 3, y: 4 },
      { x: 16, y: 7, color: [50, 180, 255, 255] },
      { x: 10, y: 2, color: [255, 255, 255, 0] },
    ],
  ]);
  const candidates = detectLightCandidates(f.asset, f.images);
  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates, detectLightCandidates(f.asset, f.images));
  assert.ok(candidates.some((source) => source.color === '#ffd232'));
  assert.ok(candidates.some((source) => source.color === '#32b4ff'));
  assert.ok(
    candidates.every(
      (source) => source.x % 1 === 0.5 && source.y % 1 === 0.5 && source.score >= 0 && source.score <= 1,
    ),
  );
  const solid = fixture([[{ x: 0, y: 0, width: 24, height: 16, color: [255, 255, 255, 255] }]]);
  assert.deepEqual(detectLightCandidates(solid.asset, solid.images), []);
});

test('tracking follows actual motion in both directions from a nonzero seed frame', () => {
  const f = fixture([[{ x: 5, y: 6 }], [{ x: 6, y: 6 }], [{ x: 7, y: 5 }], [{ x: 6, y: 6 }]]);
  const seed = detectLightCandidates(f.asset, f.images, { frameIndex: 2 })[0];
  const observations = trackLightCandidate(f.asset, f.images, seed);
  assert.equal(observations.length, 4);
  assert.deepEqual(
    observations.map((point) => [point.x, point.y]),
    [
      [5.5, 6.5],
      [6.5, 6.5],
      [7.5, 5.5],
      [6.5, 6.5],
    ],
  );
  assert.ok(observations.every((point) => point.enabled && point.confidence >= 0.62));
  assert.deepEqual(observations, trackLightCandidate(f.asset, f.images, seed));
});

test('an occluded source disables that frame and never hops to its similar neighbor', () => {
  const f = fixture([
    [
      { x: 6, y: 6 },
      { x: 10, y: 6 },
    ],
    [{ x: 10, y: 6 }],
    [
      { x: 7, y: 6 },
      { x: 10, y: 6 },
    ],
  ]);
  const seed = detectLightCandidates(f.asset, f.images)[0];
  assert.equal(seed.x, 6.5);
  const observations = trackLightCandidate(f.asset, f.images, seed, { searchRadius: 8 });
  assert.equal(observations[1].enabled, false);
  assert.deepEqual([observations[1].x, observations[1].y], [seed.x, seed.y]);
  assert.equal(observations[2].enabled, true);
  assert.equal(observations[2].x, 7.5);
});

test('trim offsets are source coordinates, independently of atlas placement and pivot', () => {
  const f = fixture([[{ x: 3, y: 4 }], [{ x: 4, y: 4 }]], 12, 10);
  f.asset.sourceSize = { width: 30, height: 30 };
  f.asset.pivot = { x: 15, y: 30 };
  f.asset.frames[0].trim = { x: 5, y: 7 };
  f.asset.frames[1].trim = { x: 4, y: 7 };
  const seed = detectLightCandidates(f.asset, f.images)[0];
  assert.deepEqual([seed.x, seed.y, seed.bounds.x, seed.bounds.y], [8.5, 11.5, 8, 11]);
  const observations = trackLightCandidate(f.asset, f.images, seed);
  assert.deepEqual(
    observations.map((point) => [point.x, point.y, point.enabled]),
    [
      [8.5, 11.5, true],
      [8.5, 11.5, true],
    ],
  );
});

test('different-colored replacements and distant new bright objects stay disabled', () => {
  const f = fixture([[{ x: 5, y: 6 }], [{ x: 5, y: 6, color: [60, 130, 255, 255] }], [{ x: 18, y: 6 }]]);
  const seed = detectLightCandidates(f.asset, f.images)[0];
  const observations = trackLightCandidate(f.asset, f.images, seed);
  assert.deepEqual(
    observations.map((point) => point.enabled),
    [true, false, false],
  );
  assert.ok(
    observations
      .slice(1)
      .every((point) => point.x === seed.x && point.y === seed.y && point.confidence < 0.5),
  );
});

test('bad pixel buffers, crop bounds, sensitivity, tracking radius and budgets fail clearly', () => {
  const f = fixture([[{ x: 3, y: 4 }]]),
    seed = detectLightCandidates(f.asset, f.images)[0];
  assert.throws(() => detectLightCandidates(f.asset, {}, {}), /pixel/);
  assert.throws(() => detectLightCandidates(f.asset, f.images, { sensitivity: NaN }), /sensitivity/);
  assert.throws(() => detectLightCandidates(f.asset, f.images, { frameIndex: 2 }), /frame/);
  assert.throws(() => trackLightCandidate(f.asset, f.images, seed, { searchRadius: 33 }), /search radius/);
  const broken = structuredClone(f.asset);
  broken.frames[0].rect.x = 999;
  assert.throws(() => detectLightCandidates(broken, f.images), /beyond/);
  const tooMany = structuredClone(f.asset);
  tooMany.frames = Array.from({ length: 257 }, () => tooMany.frames[0]);
  assert.throws(() => trackLightCandidate(tooMany, f.images, seed), /256/);
});
