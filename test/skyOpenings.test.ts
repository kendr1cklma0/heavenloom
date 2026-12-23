import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import {
  resolveFrame,
  selectionFromPixels,
  parseScene,
  stringifyScene,
  validateScene,
  type Scene,
  type ResolvedFrame,
} from '../src/index.ts';
import {
  openingSlope,
  openingProjection,
  openingLanding,
  openingAtlas,
  openingPassLayout,
  openingGeometryKey,
} from '../src/openings.ts';
import { OPENING_SKSL } from '../src/openings.ts';
import { renderCanvasKitFrame } from '../src/canvaskit.ts';
const require = createRequire(import.meta.url),
  ck = await require('canvaskit-wasm')({
    wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
  });
const info = (width: number, height: number) => ({
  width,
  height,
  colorType: ck.ColorType.RGBA_8888,
  alphaType: ck.AlphaType.Premul,
  colorSpace: ck.ColorSpace.SRGB,
});
function fixture(window = false): Scene {
  const w = 240,
    h = 200,
    pixels = new Uint8Array(w * h);
  for (let y = window ? 20 : 8; y < (window ? 50 : 18); y++)
    for (let x = window ? 3 : 110; x < (window ? 9 : 120); x++)
      if (y % 6 !== 0 && x % 4 !== 0) pixels[y * w + x] = 255;
  return {
    heavenloom: 1,
    id: 'sky-openings',
    size: { width: w, height: h },
    hour: 8,
    ambient: { day: { color: '#ffffff', intensity: 0.8 }, night: { color: '#ffffff', intensity: 0.8 } },
    assets: {},
    instances: [],
    lights: [
      {
        id: 'opening',
        type: 'opening',
        angle: 235,
        elevation: 30,
        intensity: 3,
        color: '#ffd198',
        softness: 0.2,
        opening: {
          kind: window ? 'window' : 'roof',
          ...(window ? { wall: 'left' as const } : {}),
          shape: selectionFromPixels(w, h, pixels),
          followSky: false,
          skyTint: false,
          planes: [{ y: window ? 90 : 175, depth: 0.5 }],
          haze: 0.8,
        },
      },
    ],
  };
}
function projection(frame: ResolvedFrame) {
  const atlas = openingAtlas(frame),
    source = ck.MakeImage(info(atlas.width, atlas.height), atlas.pixels, atlas.width * 4),
    surface = ck.MakeSurface(atlas.width, atlas.height),
    effect = ck.RuntimeEffect.Make(OPENING_SKSL),
    child = source.makeShaderOptions(
      ck.TileMode.Decal,
      ck.TileMode.Decal,
      ck.FilterMode.Nearest,
      ck.MipmapMode.None,
    );
  try {
    for (const item of openingPassLayout(frame)) {
      const shader = effect.makeShaderWithChildren(item.uniforms, [child]),
        paint = new ck.Paint();
      try {
        paint.setShader(shader);
        surface.getCanvas().drawRect(ck.XYWHRect(...item.rect), paint);
      } finally {
        paint.delete();
        shader.delete();
      }
    }
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      return image.readPixels(0, 0, info(atlas.width, atlas.height)) as Uint8Array;
    } finally {
      image.delete();
    }
  } finally {
    child.delete();
    effect.delete();
    source.delete();
    surface.dispose();
  }
}
function centroid(bytes: Uint8Array, w: number, h: number, channel: number) {
  let n = 0,
    x = 0,
    y = 0;
  for (let py = 0; py < h; py++)
    for (let px = 0; px < w; px++) {
      const v = bytes[(py * w + px) * 4 + channel];
      n += v;
      x += v * px;
      y += v * py;
    }
  return { x: x / Math.max(1, n), y: y / Math.max(1, n), n };
}
test('window GPU projection enters the room only from its source side and reaches farther at low elevation', () => {
  const scene = fixture(true),
    light = scene.lights[0],
    at = (angle: number, elevation: number) => {
      light.angle = angle;
      light.elevation = elevation;
      return projection(resolveFrame(scene, 0));
    };
  const low = centroid(at(235, 20), 240, 200, 0),
    high = centroid(at(235, 50), 240, 200, 0);
  assert.ok(low.n > 0 && high.n > 0);
  assert.ok(low.x > high.x + 65, 'low sun has longer floor travel');
  const away = at(305, 20);
  assert.equal(centroid(away, 240, 200, 0).n, 0, 'opposite side has no direct patch');
  assert.ok(Math.max(...away.filter((_, i) => i % 4 === 1)) <= 7, 'only faint local diffuse sky remains');
  light.opening!.wall = 'right';
  const p = new Uint8Array(240 * 200);
  for (let y = 20; y < 50; y++) for (let x = 231; x < 237; x++) p[y * 240 + x] = 255;
  light.opening!.shape = selectionFromPixels(240, 200, p);
  assert.ok(centroid(at(305, 30), 240, 200, 0).n > 0, 'right wall mirrors inward');
  assert.equal(centroid(at(235, 30), 240, 200, 0).n, 0);
  assert.deepEqual(parseScene(stringifyScene(scene)), scene);
});
test('roof lean is about 35 degrees at 07/17 and continuous throughout the day, including twilight and midnight', () => {
  const scene = fixture();
  scene.lights[0].opening!.followSky = true;
  delete scene.lights[0].angle;
  const at = (h: number) => openingSlope(resolveFrame(scene, 0, { hour: h }).lights[0].angle);
  for (const h of [7, 17]) assert.ok(Math.abs((Math.atan(Math.abs(at(h))) * 180) / Math.PI - 35) < 1);
  assert.ok(Math.abs(at(12)) < 0.00001);
  assert.ok(at(7) > 0 && at(17) < 0);
  let previous = at(0);
  for (let step = 1; step <= 2400; step++) {
    const next = at(step / 100);
    assert.ok(Math.abs(next - previous) < 0.025, 'direction discontinuity at ' + step / 100);
    previous = next;
  }
  assert.equal(at(0), at(24));
});
test('windows share sun/moon direction and the moon beam is much fainter; new fields validate and round-trip', () => {
  const scene = fixture(true),
    light = scene.lights[0];
  light.opening!.followSky = true;
  delete light.angle;
  const at = (h: number) => resolveFrame(scene, 0, { hour: h }).lights[0];
  assert.ok(openingProjection(at(8)).strength > 0);
  assert.equal(openingProjection(at(16)).strength, 0);
  assert.ok(openingProjection(at(23)).strength > 0);
  assert.equal(openingProjection(at(1)).strength, 0);
  assert.ok(at(23).intensity < at(8).intensity * 0.35);
  light.opening!.planes[0].wallY = 80;
  scene.post = { spriteShoulder: 0.75 };
  assert.deepEqual(parseScene(stringifyScene(scene)), scene);
  for (const mutate of [
    (s: any) => (s.lights[0].opening.kind = 'door'),
    (s: any) => (s.lights[0].opening.wall = 'front'),
    (s: any) => delete s.lights[0].opening.wall,
    (s: any) => (s.lights[0].opening.planes[0].wallY = -1),
    (s: any) => (s.post.spriteShoulder = 1.1),
  ]) {
    const invalid = structuredClone(scene);
    mutate(invalid);
    assert.throws(() => validateScene(invalid));
  }
});
test('low roof light stretches and moves from floor toward the seam then up the back wall', () => {
  const scene = fixture(),
    light = scene.lights[0],
    plane = light.opening!.planes[0];
  light.angle = 270;
  plane.wallY = 160;
  const landing = (elevation: number) => {
    light.elevation = elevation;
    return openingLanding(plane, openingProjection(light));
  };
  assert.equal(landing(45).y, 175);
  assert.ok(landing(30).y < 175 && landing(30).y > 160);
  assert.ok(landing(8).y < 130);
  const output = (elevation: number) => {
    light.elevation = elevation;
    return projection(resolveFrame(scene, 0));
  };
  const high = centroid(output(45), 240, 200, 0),
    low = centroid(output(8), 240, 200, 0);
  assert.ok(low.y < high.y - 50);
  const before = openingGeometryKey(resolveFrame(scene, 0));
  light.elevation = 20;
  assert.notEqual(openingGeometryKey(resolveFrame(scene, 0)), before);
  delete plane.wallY;
  assert.equal(landing(8).y, 175, 'wall feature is opt in');
  const floorHigh = centroid(output(45), 240, 200, 0),
    floorLow = centroid(output(8), 240, 200, 0);
  assert.ok(floorLow.n > floorHigh.n * 1.5, 'low floor patch retains its horizontal stretch');
});
test('a low-sun wall patch is taller, feathered and dimmer than the floor, and stays inside its shaft', () => {
  const scene = fixture(),
    light = scene.lights[0],
    plane = light.opening!.planes[0],
    selected = new Uint8Array(240 * 200);
  for (let y = 8; y < 32; y++) for (let x = 95; x < 115; x++) if (x % 6 !== 0) selected[y * 240 + x] = 255;
  light.opening!.shape = selectionFromPixels(240, 200, selected);
  light.elevation = 8;
  light.angle = 270 - (Math.atan(0.5 / 0.82) * 180) / Math.PI;
  plane.depth = 0.25;
  const extent = (bytes: Uint8Array) => {
    let top = 200,
      bottom = 0,
      peak = 0;
    for (let y = 0; y < 200; y++)
      for (let x = 0; x < 240; x++) {
        const value = bytes[(y * 240 + x) * 4];
        if (value > 2) {
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
        peak = Math.max(peak, value);
      }
    return { top, bottom, height: bottom - top + 1, peak };
  };
  const floor = projection(resolveFrame(scene, 0)),
    floorBounds = extent(floor);
  plane.wallY = 160;
  const wall = projection(resolveFrame(scene, 0)),
    wallBounds = extent(wall);
  assert.ok(wallBounds.height >= floorBounds.height + 8, JSON.stringify({ floorBounds, wallBounds }));
  assert.ok(wallBounds.peak < floorBounds.peak * 0.7, 'wall receiver is dimmer');
  for (let y = 0; y < 160; y++)
    for (let x = 0; x < 240; x++) {
      const i = (y * 240 + x) * 4;
      assert.ok(wall[i] <= wall[i + 1] + 1, 'patch escapes its shaft at ' + x + ',' + y);
    }
  const rowPeak = (y: number) => {
    let peak = 0;
    for (let x = 0; x < 240; x++) peak = Math.max(peak, wall[(y * 240 + x) * 4]);
    return peak;
  };
  assert.ok(rowPeak(wallBounds.top) < wallBounds.peak * 0.5, 'soft top edge');
  assert.ok(rowPeak(wallBounds.bottom) < wallBounds.peak * 0.5, 'soft bottom edge');
  light.elevation = 45;
  const neutral = projection(resolveFrame(scene, 0));
  delete plane.wallY;
  assert.deepEqual(
    projection(resolveFrame(scene, 0)),
    neutral,
    'inactive wall deformation preserves floor pixels',
  );
});
test('strong shafts brighten sprites with dark saturated hair, hue-preserving highlights, and byte-identical backdrop', () => {
  const scene = fixture();
  scene.size = { width: 32, height: 40 };
  const p = new Uint8Array(32 * 40);
  for (let y = 1; y < 5; y++) for (let x = 10; x < 20; x++) p[y * 32 + x] = 255;
  const opening = scene.lights[0];
  opening.angle = 270;
  opening.intensity = 8;
  opening.opening!.shape = selectionFromPixels(32, 40, p);
  opening.opening!.planes = [{ y: 35 }];
  opening.opening!.haze = 1.5;
  const asset = (image: string, width: number, height: number) => ({
    sourceSize: { width, height },
    pivot: { x: 0, y: 0 },
    frames: [{ image, rect: { x: 0, y: 0, width, height }, trim: { x: 0, y: 0 }, durationMs: 1000 }],
  });
  scene.assets = { bg: asset('bg', 32, 40), hero: asset('hero', 4, 12) };
  scene.instances = [
    { id: 'bg', asset: 'bg', x: 0, y: 0, castShadow: false },
    { id: 'hero', asset: 'hero', x: 12, y: 10, castShadow: false },
  ];
  scene.post = { rim: 0 };
  const pixels = new Uint8Array(4 * 12 * 4);
  for (let i = 0; i < 48; i++) pixels.set(i < 24 ? [18, 30, 57, 255] : [150, 85, 35, 255], i * 4);
  const bg = ck.MakeImage(
      info(32, 40),
      new Uint8Array(32 * 40 * 4).fill(100).map((v, i) => (i % 4 === 3 ? 255 : v)),
      32 * 4,
    ),
    hero = ck.MakeImage(info(4, 12), pixels, 16);
  const render = (shoulder: number) => {
    scene.post!.spriteShoulder = shoulder;
    const image = renderCanvasKitFrame(ck, resolveFrame(scene, 0), { bg, hero }, { post: scene.post });
    try {
      return image.readPixels(0, 0, info(32, 40)) as Uint8Array;
    } finally {
      image.delete();
    }
  };
  try {
    const before = render(0),
      after = render(0.75);
    opening.affects = ['bg'];
    const shade = render(0.75);
    for (let y = 0; y < 40; y++)
      for (let x = 0; x < 32; x++) {
        const i = (y * 32 + x) * 4;
        if (x < 12 || x >= 16 || y < 10 || y >= 22)
          assert.deepEqual(after.subarray(i, i + 4), before.subarray(i, i + 4), 'backdrop changed');
      }
    const hair = (13 * 32 + 13) * 4,
      skin = (19 * 32 + 13) * 4;
    assert.ok(
      after[hair + 2] < 125 && after[hair + 2] > after[hair] * 1.8,
      'blue-black hair catches warm light without going grey: ' + [...after.subarray(hair, hair + 3)],
    );
    const ratio = after[hair + 2] / shade[hair + 2];
    assert.ok(ratio > 1.4 && ratio < 2.4, 'sprite brightness ratio ' + ratio);
    assert.ok(
      after[skin] < 240 && after[skin] > after[skin + 1] * 1.5 && after[skin + 1] > after[skin + 2] * 1.5,
      'warm skin keeps hue below white',
    );
    assert.ok(after[skin] < before[skin]);
  } finally {
    bg.delete();
    hero.delete();
  }
});
