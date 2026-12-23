import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import {
  parseScene,
  stringifyScene,
  resolveFrame,
  validateScene,
  selectionFromPixels,
  type Scene,
} from '../src/index.ts';
import { DISPLAY_SHADERS, displayShader } from '../src/displayShader.ts';
import { hasArtLighting, packArtUniforms } from '../src/artLighting.ts';
import {
  lightingUniforms,
  packLightingUniforms,
  sceneBufferKey,
  shadowBufferKey,
  selectShadowPassLights,
} from '../src/lighting.ts';
import { openingGeometryKey, openingShapeKey, openingSlope } from '../src/openings.ts';
import {
  skyCoverTransmission,
  skyCoverSample,
  canopySpotCoverage,
  canopySpotColor,
  skyCoverGap,
  packSkyCoverUniforms,
} from '../src/skyCover.ts';
import { renderCanvasKitFrame } from '../src/canvaskit.ts';
import { createSkiaFrameRenderer, type FrameRequest } from '../src/skiaFrameRenderer.ts';
import { trackedSkia } from './helpers/trackedSkia.ts';

const require = createRequire(import.meta.url);
const ck = await require('canvaskit-wasm')({
  wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
});
const W = 48,
  H = 48;
const info = (width = W, height = H) => ({
  width,
  height,
  colorType: ck.ColorType.RGBA_8888,
  alphaType: ck.AlphaType.Unpremul,
  colorSpace: ck.ColorSpace.SRGB,
});
function fixture(): Scene {
  return {
    heavenloom: 1,
    id: 'cover',
    size: { width: W, height: H },
    hour: 12,
    ambient: { day: { color: '#ffffff', intensity: 0.2 }, night: { color: '#ffffff', intensity: 0.2 } },
    assets: {
      bg: {
        sourceSize: { width: W, height: H },
        pivot: { x: 0, y: 0 },
        frames: [
          {
            image: 'bg',
            rect: { x: 0, y: 0, width: W, height: H },
            trim: { x: 0, y: 0 },
            durationMs: 1000,
            anchors: { lamp: { x: 24, y: 24 } },
          },
        ],
      },
    },
    instances: [{ id: 'bg', asset: 'bg', x: 0, y: 0, castShadow: false }],
    lights: [
      {
        id: 'sun',
        type: 'directional',
        angle: 270,
        elevation: 45,
        color: '#ffffff',
        intensity: 0.6,
        softness: 0,
      },
    ],
    post: { rim: 0, halo: 0 },
  };
}
const clouds = () => ({ coverage: 0.5, scale: 14, speed: 3, bands: 2, strength: 0.8, seed: 5 });
const canopy = () => ({
  openness: 0.5,
  scale: 5,
  sway: 2,
  swaySpeed: 0.25,
  bands: 2,
  strength: 0.8,
  seed: 9,
});
function render(s: Scene, ms = 0, scale = 1, base = 255) {
  const pixels = new Uint8Array(W * H * 4).fill(base);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  const bg = ck.MakeImage(info(), pixels, W * 4);
  const image = renderCanvasKitFrame(ck, resolveFrame(s, ms), { bg }, { post: s.post, displayScale: scale });
  try {
    return new Uint8Array(image.readPixels(0, 0, info(W * scale, H * scale)));
  } finally {
    image.delete();
    bg.delete();
  }
}

test('sky cover validates field paths, source types, RLE and two-source budget; JSON round-trips', () => {
  const scene = fixture();
  scene.lights[0].clouds = clouds();
  scene.lights[0].canopy = { ...canopy(), area: { width: W, height: H, runs: [0, 32] } };
  assert.deepEqual(parseScene(stringifyScene(scene)), scene);
  for (const [kind, key, value] of [
    ['clouds', 'coverage', -1],
    ['clouds', 'coverage', 1.1],
    ['clouds', 'scale', 0],
    ['clouds', 'speed', NaN],
    ['clouds', 'bands', 1.5],
    ['canopy', 'bands', 9],
    ['canopy', 'openness', 2],
    ['canopy', 'sway', -1],
    ['canopy', 'swaySpeed', -1],
    ['canopy', 'strength', 2],
    ['canopy', 'shafts', 3],
    ['canopy', 'height', -2],
    ['canopy', 'seed', Infinity],
    ['canopy', 'spotGain', -1],
    ['canopy', 'spotGain', 33],
    ['canopy', 'floorY', -1],
    ['canopy', 'floorY', H + 1],
    ['canopy', 'shimmer', 1.1],
  ] as const) {
    const bad = structuredClone(scene);
    (bad.lights[0][kind] as any)[key] = value;
    assert.throws(() => validateScene(bad), new RegExp(`lights\\[0\\].${kind}.${key}`));
  }
  for (const area of [
    { width: 1, height: H, runs: [] },
    { width: W, height: H, runs: [8, 5, 2, 3] },
    { width: W, height: H, runs: [W * H, 1] },
  ]) {
    const bad = structuredClone(scene);
    bad.lights[0].canopy!.area = area;
    assert.throws(() => validateScene(bad), /canopy.area/);
  }
  for (const type of ['point', 'opening', undefined] as const)
    for (const kind of ['clouds', 'canopy'] as const) {
      const bad = fixture();
      bad.lights[0] = {
        ...bad.lights[0],
        type,
        instance: 'bg',
        anchor: 'lamp',
        radius: 50,
        [kind]: scene.lights[0][kind],
      };
      assert.throws(() => validateScene(bad), new RegExp(kind));
    }
  scene.lights.push({ ...scene.lights[0], id: 'moon' });
  validateScene(scene);
  scene.lights.push({ ...scene.lights[0], id: 'third', enabled: false });
  assert.throws(() => validateScene(scene), /at most 2.*clouds\/canopy/);
});

test('cover receiver IDs validate separately and round-trip, including empty opt-out lists', () => {
  for (const kind of ['clouds', 'canopy'] as const) {
    const scene = fixture();
    scene.lights[0][kind] = { ...(kind === 'clouds' ? clouds() : canopy()), affects: ['bg'] } as any;
    assert.deepEqual(parseScene(stringifyScene(scene)), scene);
    for (const affects of [['unknown'], [null], 'bg']) {
      const bad = structuredClone(scene);
      bad.lights[0][kind]!.affects = affects as any;
      assert.throws(() => validateScene(bad), new RegExp(`${kind}.affects`));
    }
    scene.lights[0][kind]!.affects = [];
    assert.deepEqual(render(scene, 3000), render(fixture(), 3000));
  }
});

test('GPU cover filtering uses the visible owner, independently for clouds and canopy, AND painted area', () => {
  const scene = fixture();
  scene.assets.actor = {
    sourceSize: { width: 10, height: 12 },
    pivot: { x: 0, y: 0 },
    frames: [
      { image: 'bg', rect: { x: 0, y: 0, width: 10, height: 12 }, trim: { x: 0, y: 0 }, durationMs: 1000 },
    ],
  };
  scene.instances.push({ id: 'actor', asset: 'actor', x: 28, y: 20 });
  const plain = render(scene),
    at = (x: number, y: number) => (y * W + x) * 4;
  scene.lights[0].clouds = { ...clouds(), coverage: 1, strength: 1, affects: ['actor'] };
  const actorCloud = render(scene);
  assert.deepEqual(
    actorCloud.subarray(at(10, 24), at(10, 24) + 4),
    plain.subarray(at(10, 24), at(10, 24) + 4),
  );
  assert.ok(actorCloud[at(30, 24)] < plain[at(30, 24)] * 0.5);
  scene.lights[0].clouds.affects = ['bg'];
  const backdropCloud = render(scene);
  assert.deepEqual(
    backdropCloud.subarray(at(30, 24), at(30, 24) + 4),
    plain.subarray(at(30, 24), at(30, 24) + 4),
  );
  assert.ok(backdropCloud[at(10, 24)] < plain[at(10, 24)] * 0.5);
  delete scene.lights[0].clouds;
  const selected = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) selected.fill(255, y * W + 24, (y + 1) * W);
  scene.lights[0].canopy = { ...canopy(), affects: ['bg'], area: selectionFromPixels(W, H, selected) };
  const area = render(scene);
  let changed = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = at(x, y),
        actor = x >= 28 && x < 38 && y >= 20 && y < 32;
      if (x < 24 || actor)
        assert.deepEqual(
          area.subarray(i, i + 4),
          plain.subarray(i, i + 4),
          'both region and visible owner must receive canopy',
        );
      else changed += Number(area[i] !== plain[i]);
    }
  assert.ok(changed > 100);
  // Movement changes the owner sampled at a point; the list still names the actor.
  scene.lights[0].canopy.affects = ['actor'];
  scene.instances[1].x = 4;
  const outside = render(scene);
  assert.deepEqual(
    outside,
    render({ ...scene, lights: scene.lights.map((l) => ({ ...l, canopy: undefined })) }),
  );
  scene.instances[1].x = 28;
  assert.notDeepEqual(render(scene), plain);
});

test('cover receiver texture addresses owner 255 independently of lower owner groups', () => {
  const scene = fixture();
  scene.assets.dot = {
    sourceSize: { width: 1, height: 1 },
    pivot: { x: 0, y: 0 },
    frames: [
      { image: 'bg', rect: { x: 0, y: 0, width: 1, height: 1 }, trim: { x: 0, y: 0 }, durationMs: 1000 },
    ],
  };
  for (let i = 0; i < 254; i++)
    scene.instances.push({ id: `dot-${i}`, asset: 'dot', x: i % W, y: Math.floor(i / W) });
  const plain = render(scene);
  scene.lights[0].clouds = { ...clouds(), coverage: 1, strength: 1, affects: ['dot-253'] };
  const covered = render(scene),
    target = (5 * W + 13) * 4,
    neighbor = target - 4;
  assert.equal(covered[target], 51);
  assert.equal(covered[neighbor], plain[neighbor]);
  assert.notEqual(covered[target], plain[target]);
});

test('omitted cover retains program, hash and pixels; neutral and fully blocked endpoints preserve ambient', () => {
  const scene = fixture(),
    before = render(scene),
    frame = resolveFrame(scene, 0),
    variant = displayShader(frame);
  assert.equal(variant, 'legacy-unshadowed');
  assert.ok(!DISPLAY_SHADERS[variant].includes('coverNoise'));
  const hash = (s: string) => {
    let h = 2166136261;
    for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return h >>> 0;
  };
  assert.equal(
    hash(DISPLAY_SHADERS[displayShader(resolveFrame(parseScene(stringifyScene(scene)), 999))]),
    hash(DISPLAY_SHADERS[variant]),
  );
  assert.deepEqual(render(scene, 7000), before);
  scene.lights[0].clouds = { ...clouds(), coverage: 0, shafts: 2 };
  scene.lights[0].canopy = { ...canopy(), openness: 1, shafts: 2 };
  assert.deepEqual(render(scene, 7000), before);
  const ambient = render({ ...scene, lights: [] });
  scene.lights[0].clouds = { ...clouds(), coverage: 1, strength: 1 };
  assert.deepEqual(render(scene), ambient);
  delete scene.lights[0].clouds;
  scene.lights[0].canopy = { ...canopy(), openness: 0, strength: 1 };
  const between = structuredClone(scene);
  delete between.lights[0].canopy;
  between.lights[0].intensity *= 0.9;
  assert.deepEqual(
    render(scene),
    render(between),
    'closed canopy only dims direct sunlight by 10%, retaining the painting',
  );
});

test('clouds advect at signed scene-pixel speed while evolving slowly; canopy returns without cumulative drift', () => {
  const cover = { id: 'sun', angle: 270, clouds: clouds() },
    t = 2,
    shift = cover.clouds.speed * t;
  let error = 0,
    changed = 0;
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 128; x++) {
      const a = skyCoverTransmission(cover, x, y, 0),
        b = skyCoverTransmission(cover, x + shift, y, t);
      error += Math.abs(a - b);
      changed += Number(a !== skyCoverTransmission(cover, x, y, t));
    }
  assert.ok(error / (64 * 128) < 0.04, 'slow morph retains the advected pattern');
  assert.ok(changed > 100);
  cover.clouds.speed = -3;
  assert.ok(Math.abs(skyCoverTransmission(cover, 20, 10, 0) - skyCoverTransmission(cover, 14, 10, 2)) < 0.41);
  cover.clouds.speed = 0;
  for (let x = 0; x < 64; x++)
    assert.equal(skyCoverTransmission(cover, x, 5, 0), skyCoverTransmission(cover, x, 5, 900));
  const leaf = { id: 'sun', angle: 245, canopy: { ...canopy(), shimmer: 0 } };
  let moved = 0;
  for (let x = 0; x < 64; x++)
    for (let y = 0; y < 24; y++) {
      const a = skyCoverTransmission(leaf, x, y, 0);
      assert.equal(a, skyCoverTransmission(leaf, x, y, 4));
      assert.equal(a, skyCoverTransmission(leaf, x, y, 400));
      moved += Number(a !== skyCoverTransmission(leaf, x, y, 1));
    }
  assert.ok(moved > 20);
  leaf.canopy.swaySpeed = 0;
  assert.equal(skyCoverTransmission(leaf, 8, 9, 0), skyCoverTransmission(leaf, 8, 9, 100));
});

test('quantized cover is scene-pixel constant at 3x; CPU reference agrees with real CanvasKit', () => {
  const scene = fixture();
  scene.lights[0].clouds = clouds();
  for (const kind of ['clouds', 'canopy'] as const)
    for (const bands of [0, 1, 2, 4, 8]) {
      delete scene.lights[0].clouds;
      delete scene.lights[0].canopy;
      if (kind === 'clouds') scene.lights[0].clouds = { ...clouds(), bands };
      else scene.lights[0].canopy = { ...canopy(), bands };
      const bytes = render(scene, 250, 3, 80),
        levels = new Set<number>(),
        cover = resolveFrame(scene, 250).skyCovers![0];
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const i = (y * 3 * W * 3 + x * 3) * 4,
            v = bytes[i];
          levels.add(v);
          const sample = skyCoverSample(cover, x, y, 0.25, 'bg'),
            base = (80 / 255) * (0.2 + 0.6 * sample.transmission);
          const expected = Math.round(canopySpotColor([80 / 255], [base], [0.6 * sample.spot])[0] * 255);
          assert.ok(Math.abs(v - expected) <= 1, `${kind} ${bands}: CPU ${expected} GPU ${v} at ${x},${y}`);
          for (let dy = 0; dy < 3; dy++)
            for (let dx = 0; dx < 3; dx++) assert.equal(bytes[((y * 3 + dy) * W * 3 + x * 3 + dx) * 4], v);
        }
      assert.ok(
        levels.size <= (bands === 0 ? 2 : bands + 1),
        `${kind}: ${levels.size} levels for ${bands} bands`,
      );
    }
  assert.equal(skyCoverGap(0.5, 0, 8), 0);
  assert.equal(skyCoverGap(0.5, 1, 8), 1);
});

test('canopy RLE limits receiving area; combined covers multiply, sun angle shears with time of day', () => {
  const scene = fixture(),
    selected = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) selected.fill(255, y * W, y * W + W / 2);
  const plain = render(scene);
  scene.lights[0].canopy = { ...canopy(), area: selectionFromPixels(W, H, selected) };
  const leaf = render(scene, 1000);
  let changed = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (x >= W / 2) assert.equal(leaf[i], plain[i]);
      else changed += Number(leaf[i] !== plain[i]);
    }
  assert.ok(changed > 20);
  scene.lights[0].clouds = clouds();
  scene.lights[0].cycle = 'sun';
  const a = resolveFrame(scene, 0, { hour: 7 }),
    b = resolveFrame(scene, 0, { hour: 12 }),
    c = resolveFrame(scene, 0, { hour: 17 });
  assert.ok(Math.abs(openingSlope(a.skyCovers![0].angle)) > 0.6);
  assert.ok(Math.abs(openingSlope(b.skyCovers![0].angle)) < 0.001);
  assert.ok(openingSlope(c.skyCovers![0].angle) < -0.6);
  assert.notDeepEqual(render({ ...scene, hour: 7 }), render({ ...scene, hour: 12 }));
  for (let x = 0; x < W; x++) {
    const cover = a.skyCovers![0],
      v = skyCoverTransmission(cover, x, 20, 0);
    assert.ok(
      Math.abs(
        v -
          skyCoverTransmission({ ...cover, canopy: undefined }, x, 20, 0) *
            skyCoverTransmission({ ...cover, clouds: undefined }, x, 20, 0),
      ) < 1e-10,
    );
  }
});

test('leaf light is a fixed-cost patch field: flat on the floor, tall on upright surfaces, lit in uneven clusters', () => {
  const size = { width: 220, height: 220 },
    cover = (patch = {}) => ({
      id: 'sun',
      angle: 270,
      canopy: { openness: 0.6, scale: 7, sway: 0, shimmer: 0, seed: 5, ...patch },
    });
  const field = (c: ReturnType<typeof cover>, caster = false) =>
    Array.from({ length: size.width * size.height }, (_, p) =>
      canopySpotCoverage(c, p % size.width, Math.floor(p / size.width), 0, caster),
    );
  // Average run lengths compare spot proportions without assuming a kernel shape.
  const run = (values: number[], step: number) => {
    let on = 0,
      starts = 0;
    values.forEach((v, p) => {
      if (v) {
        on++;
        const edge = step === 1 ? p % size.width === 0 : p < size.width;
        if (edge || !values[p - step]) starts++;
      }
    });
    return on / starts;
  };
  const wall = field(cover()),
    floor = field(cover({ floorY: 0 }));
  assert.ok(run(floor, 1) / run(floor, size.width) > 1.8, 'floor light is foreshortened');
  assert.ok(run(wall, size.width) / run(wall, 1) > 1.05, 'upright light is stretched');
  const actor = field(cover({ floorY: 0 }), true);
  assert.ok(run(actor, size.width) / run(actor, 1) > 1.05, 'actors standing on the floor stay upright');
  for (const values of [wall, floor]) {
    const lit = values.filter(Boolean).length / values.length;
    assert.ok(lit > 0.1 && lit < 0.4, `lit share ${lit}`);
    const blocks = Array.from({ length: 25 }, (_, b) => {
      let n = 0;
      for (let y = 0; y < 44; y++)
        for (let x = 0; x < 44; x++)
          n += Number(values[(Math.floor(b / 5) * 44 + y) * size.width + (b % 5) * 44 + x] > 0);
      return n / 1936;
    });
    assert.ok(Math.max(...blocks) > Math.min(...blocks) * 3 + 0.1, 'some ground is crowded, some bare');
  }
  let previous = 0;
  for (const openness of [0.2, 0.5, 0.8]) {
    const lit = field(cover({ openness })).filter(Boolean).length;
    assert.ok(lit > previous, 'openness adds light');
    previous = lit;
  }
  // Smooth bands expose a missed neighbour cell as a jump on a straight seam.
  const smooth = field(cover({ bands: 1000, scale: 16 }));
  let steepest = 0;
  smooth.forEach((v, p) => {
    if (p % size.width) steepest = Math.max(steepest, Math.abs(v - smooth[p - 1]));
    if (p >= size.width) steepest = Math.max(steepest, Math.abs(v - smooth[p - size.width]));
  });
  assert.ok(steepest < 0.75, `no cut-off patches: ${steepest}`);
});

test('shimmer eases gaps in and out: visible over seconds, never a flash between frames', () => {
  const cover = {
    id: 'sun',
    angle: 270,
    canopy: { openness: 0.8, scale: 7, sway: 0, shimmer: 1, bands: 1000, seed: 5 },
  };
  let largest = 0,
    changed = 0;
  for (let y = 0; y < 60; y += 2)
    for (let x = 0; x < 60; x += 2) {
      const start = canopySpotCoverage(cover, x, y, 1);
      largest = Math.max(largest, Math.abs(start - canopySpotCoverage(cover, x, y, 1 + 1 / 60)));
      changed += Number(Math.abs(start - canopySpotCoverage(cover, x, y, 3)) > 0.1);
    }
  assert.ok(largest < 0.08, `largest frame step ${largest}`);
  assert.ok(changed > 40);
});

test('an actor crossing the painted canopy is lit over its whole body while the wall behind it is not', () => {
  const scene = fixture();
  scene.lights[0].intensity = 0.3;
  scene.assets.actor = {
    sourceSize: { width: 16, height: 32 },
    pivot: { x: 0, y: 0 },
    frames: [
      { image: 'bg', rect: { x: 0, y: 0, width: 16, height: 32 }, trim: { x: 0, y: 0 }, durationMs: 1000 },
    ],
  };
  scene.instances.push({ id: 'actor', asset: 'actor', x: 28, y: 8 });
  const plain = render(scene, 0, 1, 80),
    floor = new Uint8Array(W * H);
  for (let y = 40; y < H; y++) floor.fill(255, y * W + 24, (y + 1) * W);
  scene.lights[0].canopy = { ...canopy(), openness: 0.95, sway: 0, area: selectionFromPixels(W, H, floor) };
  const lit = render(scene, 0, 1, 80);
  let body = 0;
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (x >= 28 && x < 44 && y >= 8) body += Number(lit[i] > plain[i] + 10);
      else assert.equal(lit[i], plain[i], `wall ${x},${y}`);
    }
  assert.ok(body > 40, `actor light ${body}`);
  scene.instances[1].x = 4;
  const before = structuredClone(scene);
  delete before.lights[0].canopy;
  const away = render(scene, 0, 1, 80),
    bare = render(before, 0, 1, 80);
  for (let y = 8; y < 40; y++)
    for (let x = 4; x < 20; x++)
      assert.equal(
        away[(y * W + x) * 4],
        bare[(y * W + x) * 4],
        'outside the canopy columns the actor is unchanged',
      );
});

test('lit paint keeps its hue, stays below white and never darkens', () => {
  const skin = [0.8, 0.55, 0.42],
    lit = skin.map((v) => v * 0.9),
    sun = canopySpotColor(skin, lit, [3, 2.9, 2.6]);
  sun.forEach((v, c) => {
    assert.ok(v > lit[c]);
    assert.ok(v <= 0.94);
  });
  assert.ok(sun[0] > sun[1] && sun[1] > sun[2]);
  assert.ok(sun[2] / sun[0] > lit[2] / lit[0], 'sunlit skin turns paler, not more orange');
  for (const v of canopySpotColor([1, 1, 1], [0.97, 0.97, 0.97], [3, 3, 3]))
    assert.ok(Math.abs(v - 0.97) < 0.0001, 'brighter originals are preserved');
});

test('covered source leaves other lights, unlit art and fixed openings unchanged; followers inherit cover', () => {
  const scene = fixture();
  scene.lights[0].clouds = { ...clouds(), coverage: 1, strength: 1 };
  scene.lights.push(
    {
      id: 'fill',
      type: 'directional',
      color: '#8090ff',
      intensity: 0.2,
      softness: 0,
      angle: 270,
      elevation: 45,
    },
    {
      id: 'lamp',
      type: 'point',
      instance: 'bg',
      anchor: 'lamp',
      color: '#ff8080',
      intensity: 0.4,
      softness: 0,
      radius: 100,
    },
  );
  assert.deepEqual(render(scene), render({ ...scene, lights: scene.lights.slice(1) }));
  scene.instances[0].lit = false;
  assert.deepEqual(render(scene), render({ ...scene, lights: [] }));
  scene.instances[0].lit = true;
  const shape = { width: W, height: H, runs: [2 * W + 10, 20] };
  scene.lights = [
    { ...scene.lights[0], cycle: 'sun', affects: [] },
    {
      id: 'roof',
      type: 'opening',
      color: '#ffffff',
      intensity: 0.3,
      softness: 0,
      opening: { shape, planes: [{ y: 35 }], skyTint: false, haze: 0.5 },
    },
  ];
  const ambient = render({ ...scene, lights: [] });
  assert.deepEqual(render(scene), ambient, 'followSky patches and haze disappear under full cover');
  scene.lights[1].opening!.followSky = false;
  assert.notDeepEqual(render(scene), ambient);
  scene.lights = scene.lights.slice(0, 1);
  scene.lights[0].affects = undefined;
  scene.lights[0].shafts = 0.5;
  scene.lights[0].shaftOpening = { shape, planes: [{ y: 35 }], skyTint: false };
  assert.deepEqual(render(scene), ambient, 'derived aperture and legacy surface both follow their source');
});

test('full cover removes legacy haze and sprite glare, while procedural air and surface share the resolved angle', () => {
  const scene = fixture();
  scene.assets.actor = {
    sourceSize: { width: 6, height: 12 },
    pivot: { x: 0, y: 0 },
    frames: [
      { image: 'bg', rect: { x: 0, y: 0, width: 6, height: 12 }, trim: { x: 0, y: 0 }, durationMs: 1000 },
    ],
  };
  scene.instances.push({ id: 'actor', asset: 'actor', x: 16, y: 20 });
  scene.post = { halo: 1, rim: 0.6 };
  scene.lights[0].shafts = 1;
  scene.lights[0].clouds = { ...clouds(), coverage: 1, strength: 1 };
  const ambient = render({ ...scene, lights: [] });
  assert.deepEqual(render(scene), ambient);
  scene.lights[0].shaftOpening = {
    shape: { width: W, height: H, runs: [2 * W + 12, 24] },
    planes: [{ y: 36 }],
    skyTint: false,
  };
  assert.deepEqual(render(scene), ambient, 'blocked aperture cannot trigger glare compression on actors');
  delete scene.lights[0].shaftOpening;
  scene.lights[0].shafts = 0;
  scene.lights[0].clouds = { ...clouds(), shafts: 1 };
  scene.lights[0].canopy = { ...canopy(), shafts: 1 };
  scene.instances = scene.instances.slice(0, 1);
  scene.ambient.day.intensity = 0;
  scene.ambient.night.intensity = 0;
  scene.instances[0].time = 'day';
  scene.lights[0].cycle = 'sun';
  const frames = [7, 12, 17].map((hour) => resolveFrame(scene, 250, { hour }));
  const air = frames.map((frame) => render({ ...scene, hour: frame.hour }, 250, 1, 0));
  assert.ok(
    air.every((bytes) => bytes.some((v, i) => i % 4 !== 3 && v > 0)),
    'each hour emits procedural air',
  );
  assert.notDeepEqual(air[0], air[1]);
  assert.notDeepEqual(air[1], air[2]);
  for (const frame of frames) {
    const u = packSkyCoverUniforms(frame);
    assert.ok(
      u.includes(openingSlope(frame.lights[0].angle)),
      'air and surface receive the actual resolved shear',
    );
  }
});

test('overlapping sun/moon cover preserves the unblocked source color in sky-following openings', () => {
  const scene = fixture();
  scene.hour = 18;
  scene.lights = [
    {
      ...scene.lights[0],
      cycle: 'sun',
      color: '#ff0000',
      affects: [],
      clouds: { ...clouds(), coverage: 1, strength: 1 },
    },
    {
      id: 'moon',
      type: 'directional',
      cycle: 'moon',
      color: '#0000ff',
      intensity: 0.3,
      softness: 0,
      angle: 270,
      elevation: 45,
      affects: [],
      canopy: { ...canopy(), openness: 1 },
    },
    {
      id: 'roof',
      type: 'opening',
      color: '#ffffff',
      intensity: 0.6,
      softness: 0,
      opening: {
        shape: { width: W, height: H, runs: [2 * W + 8, 30] },
        planes: [{ y: 35 }],
        skyTint: false,
        haze: 0.7,
      },
    },
  ];
  const covered = render(scene);
  scene.lights[0].intensity = 0;
  const moonOnly = render(scene);
  for (let i = 0; i < covered.length; i++)
    assert.ok(
      Math.abs(covered[i] - moonOnly[i]) <= 1,
      'covered sunlight must not dim or recolor moonlight in a shared aperture',
    );
});

test('moving covers reuse real renderer scene/opening/shadow caches and compile once, with CanvasKit parity', () => {
  const h = trackedSkia(ck),
    api = h.api,
    scene = fixture();
  const data = api.Data.fromBytes(new Uint8Array(W * H * 4).fill(255));
  const bg = api.Image.MakeImage({ width: W, height: H, colorType: 4, alphaType: 2 }, data, W * 4);
  data.dispose();
  const images = { bg },
    renderer = createSkiaFrameRenderer(api, false);
  const selected = new Uint8Array(W * H);
  selected.fill(255, 4 * W + 8, 4 * W + 24);
  scene.lights[0] = {
    ...scene.lights[0],
    cycle: 'sun',
    shadows: true,
    clouds: clouds(),
    canopy: { ...canopy(), area: selectionFromPixels(W, H, selected) },
    shaftOpening: { shape: selectionFromPixels(W, H, selected), planes: [{ y: 35 }], skyTint: false },
    shafts: 0.5,
  };
  scene.lights[0].clouds!.affects = ['bg'];
  scene.lights[0].canopy!.affects = ['bg'];
  const request = (ms: number): FrameRequest => {
    const frame = resolveFrame(scene, ms);
    return {
      frame,
      images,
      textureVersion: 1,
      sceneKey: sceneBufferKey(frame),
      shadowKey: shadowBufferKey(frame, scene.post),
      hasShadows: selectShadowPassLights(frame).length > 0,
      width: W,
      height: H,
      scale: 1,
      uniforms: packLightingUniforms(lightingUniforms(frame, 1, scene.post)),
      post: scene.post,
      variant: displayShader(frame, scene.post),
      artKey: openingShapeKey(frame),
      openingKey: openingGeometryKey(frame),
      artUniforms: hasArtLighting(frame, scene.post) ? packArtUniforms(frame, scene.post) : undefined,
    };
  };
  const pictures: any[] = [];
  let disposed = false;
  try {
    for (let i = 0; i < 48; i++) {
      const req = request(i * 100),
        picture = renderer.render(req);
      pictures.push(picture);
      const m = renderer.metrics();
      if (i === 0) {
        assert.ok(m.sceneRefreshed);
        assert.ok(m.shadowRefreshed);
        assert.ok(m.openingRefreshed);
        assert.ok(m.canopyUploaded);
        assert.ok(m.coverReceiversUploaded);
      } else {
        assert.equal(m.sceneRefreshed, false);
        assert.equal(m.shadowRefreshed, false);
        assert.equal(m.openingRefreshed, false);
        assert.equal(m.shapeUploaded, false);
        assert.ok(!m.canopyUploaded);
        assert.ok(!m.coverReceiversUploaded);
      }
      assert.equal(m.displayCompileCount, 2);
      if (i % 12 === 0) {
        const surface = api.Surface.Make(W, H),
          reference = renderCanvasKitFrame(ck, req.frame, { bg: bg.ref }, { post: scene.post });
        try {
          surface.getCanvas().clear(api.Color('transparent'));
          surface.getCanvas().drawPicture(picture);
          surface.flush();
          const out = surface.makeImageSnapshot();
          try {
            assert.deepEqual(out.ref.readPixels(0, 0, info()), reference.readPixels(0, 0, info()));
          } finally {
            out.dispose();
          }
        } finally {
          surface.dispose();
          reference.delete();
        }
      }
      const effect = ck.RuntimeEffect.Make(DISPLAY_SHADERS[req.variant!]);
      try {
        assert.equal(
          effect.getUniformFloatCount(),
          req.uniforms.length + (req.artUniforms?.length ?? 0) + packSkyCoverUniforms(req.frame).length,
        );
      } finally {
        effect.delete();
      }
    }
    scene.lights[0].canopy!.area = { width: W, height: H, runs: [0, W * H] };
    renderer.render(request(5000)).dispose();
    assert.ok(renderer.metrics().canopyUploaded);
    assert.equal(renderer.metrics().openingRefreshed, false);
    assert.equal(renderer.metrics().shadowRefreshed, false);
    scene.lights[0].canopy!.affects = ['bg'];
    renderer.render(request(6000)).dispose();
    assert.ok(
      renderer.metrics().coverReceiversUploaded,
      'a replacement affects list rebuilds the owner table',
    );
    assert.ok(!renderer.metrics().canopyUploaded);
    assert.equal(renderer.metrics().openingRefreshed, false);
    assert.equal(renderer.metrics().shadowRefreshed, false);
    assert.equal(renderer.metrics().sceneRefreshed, false);
    scene.instances[0].x = 1;
    renderer.render(request(7000)).dispose();
    assert.equal(renderer.metrics().sceneRefreshed, true);
    assert.ok(!renderer.metrics().coverReceiversUploaded, 'moving owners reuse the receiving table');
    renderer.dispose();
    disposed = true;
    const surface = api.Surface.Make(W, H);
    try {
      for (const picture of pictures.toReversed()) surface.getCanvas().drawPicture(picture);
      surface.flush();
    } finally {
      surface.dispose();
    }
  } finally {
    if (!disposed) renderer.dispose();
    pictures.forEach((p) => p.dispose());
    bg.dispose();
  }
  assert.deepEqual(h.live(), {}, 'all handles released after deferred pictures and caches');
});
