import { renderLegacyFrame } from './helpers/originalLighting.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import {
  LIGHT_LIMIT,
  SCENE_SKSL,
  renderSceneBuffers,
  lightingUniforms,
  packLightingUniforms,
  sceneBufferKey,
  shadowBufferKey,
  selectShadowLights,
} from '../src/lighting.ts';
import { renderCanvasKitFrame } from '../src/canvaskit.ts';
import { resolveFrame, validateScene, selectionFromPixels, skyWeights, type Scene } from '../src/index.ts';

const require = createRequire(import.meta.url);
// CanvasKit's full declarations pull browser globals into the pure Node project.
// Keep that optional platform boundary here; all scene data stays strictly typed.
const CanvasKitInit = require('canvaskit-wasm') as (options: { wasmBinary: Uint8Array }) => Promise<any>;
const ck = await CanvasKitInit({
  wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
});
type Texture = { width: number; height: number; pixels: number[] };
const row = (...pixels: number[][]): Texture => ({ width: pixels.length, height: 1, pixels: pixels.flat() });
const white = [100, 100, 100, 255];

function scene(width = 4): Scene {
  return {
    heavenloom: 1,
    id: 'shader-test',
    size: { width, height: 1 },
    hour: 12,
    ambient: { day: { color: '#ffffff', intensity: 1 }, night: { color: '#204080', intensity: 0.25 } },
    assets: {
      pixels: {
        sourceSize: { width, height: 1 },
        pivot: { x: 0, y: 0 },
        frames: [
          {
            image: 'pixels',
            rect: { x: 0, y: 0, width, height: 1 },
            trim: { x: 0, y: 0 },
            durationMs: 100,
            anchors: { flame: { x: 0.5, y: 0.5 } },
          },
        ],
      },
    },
    instances: [{ id: 'sprite', asset: 'pixels', x: 0, y: 0 }],
    lights: [],
    post: { halo: 0 },
  };
}

/** Execute the production shader on a real Skia raster surface, no shader mock. */
function render(
  value: Scene,
  textures: Record<string, Texture>,
  hour = value.hour,
  timeMs = 0,
  displayScale = 1,
  legacy = false,
): Uint8Array {
  const frame = resolveFrame(validateScene(value), timeMs, { hour });
  const images: Record<string, any> = Object.create(null);
  let output: any;
  try {
    for (const [key, texture] of Object.entries(textures)) {
      assert.equal(texture.pixels.length, texture.width * texture.height * 4);
      images[key] = ck.MakeImage(
        {
          width: texture.width,
          height: texture.height,
          colorType: ck.ColorType.RGBA_8888,
          alphaType: ck.AlphaType.Unpremul,
          colorSpace: ck.ColorSpace.SRGB,
        },
        Uint8Array.from(texture.pixels),
        texture.width * 4,
      );
      assert.ok(images[key], 'texture ' + key);
    }
    output = legacy
      ? renderLegacyFrame(ck, frame, images, displayScale, value.post)
      : renderCanvasKitFrame(ck, frame, images, { displayScale, post: value.post });
    const bytes = output.readPixels(0, 0, {
      width: frame.width * displayScale,
      height: frame.height * displayScale,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    });
    assert.ok(bytes instanceof Uint8Array, 'Skia readback returns RGBA');
    return new Uint8Array(bytes);
  } finally {
    output?.delete();
    Object.values(images).forEach((image) => image.delete());
  }
}
function pixel(bytes: Uint8Array, x: number, y = 0, width = bytes.length / 4): number[] {
  return [...bytes.slice((y * width + x) * 4, (y * width + x + 1) * 4)];
}
function close(actual: number[], expected: number[], tolerance = 1): void {
  assert.equal(actual.length, expected.length);
  actual.forEach((n, i) =>
    assert.ok(Math.abs(n - expected[i]) <= tolerance, `channel ${i}: ${actual} ≈ ${expected}`),
  );
}

test('painted sky crossfades stay opaque and linear, bypass ambient, lights and color grade', () => {
  const s = scene(1);
  for (const key of ['day', 'dusk', 'night'])
    s.assets[key] = {
      ...structuredClone(s.assets.pixels),
      frames: [{ ...s.assets.pixels.frames[0], image: key }],
    };
  s.instances = (['day', 'dusk', 'night'] as const).map((time) => ({
    id: time,
    asset: time,
    x: 0,
    y: 0,
    time,
    lit: false,
    castShadow: true,
  }));
  s.lights = [
    {
      id: 'sun',
      type: 'directional',
      angle: 270,
      elevation: 45,
      color: '#ff0000',
      intensity: 8,
      softness: 0,
      shadows: true,
    },
  ];
  s.ambient = {
    day: { color: '#000000', intensity: 0 },
    dusk: { color: '#000000', intensity: 0 },
    night: { color: '#000000', intensity: 0 },
  };
  s.post = { exposure: 0.2, vignette: 1, contrast: 2, saturation: 0, shadowTint: '#00ff00' };
  const textures = {
    day: row([240, 120, 40, 255]),
    dusk: row([120, 40, 80, 255]),
    night: row([10, 30, 70, 255]),
  };
  for (const [hour, expected] of [
    [12, [240, 120, 40, 255]],
    [6, [120, 40, 80, 255]],
    [0, [10, 30, 70, 255]],
    [6.75, [180, 80, 60, 255]],
    [18.75, [65, 35, 75, 255]],
  ] as const)
    close([...render(s, textures, hour)], [...expected]);
  for (const boundary of [4.5, 6, 7.5, 16.5, 18, 19.5, 24])
    close([...render(s, textures, boundary - 0.001)], [...render(s, textures, boundary + 0.001)]);
  // A lit foreground still receives ambient and grade over the painted sky.
  s.instances.push({ id: 'foreground', asset: 'pixels', x: 0, y: 0 });
  s.lights = [];
  s.post = { halo: 0 };
  assert.deepEqual([...render(s, { ...textures, pixels: row([100, 100, 100, 255]) }, 0)], [0, 0, 0, 255]);
});

test('scheduled sprite opacity fades albedo, emission and caster masks and invalidates buffers', () => {
  const s = scene(1);
  s.instances[0].time = 'day';
  s.assets.pixels.frames[0].emissiveImage = 'pixels';
  const noon = resolveFrame(s, 0, { hour: 12 }),
    fade = resolveFrame(s, 0, { hour: 6.75 });
  assert.notEqual(sceneBufferKey(noon), sceneBufferKey(fade));
  const effect = ck.RuntimeEffect.Make(SCENE_SKSL),
    image = ck.MakeImage(
      {
        width: 1,
        height: 1,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      },
      Uint8Array.from([100, 80, 60, 255]),
      4,
    );
  try {
    const buffers = renderSceneBuffers(
      fade,
      { pixels: image },
      {
        makeSurface(w, h) {
          return ck.MakeSurface(w, h);
        },
        draw(surface: any, rect, values, source: any, emission: any) {
          const children = [source, emission].map((texture) =>
            texture.makeShaderOptions(
              ck.TileMode.Decal,
              ck.TileMode.Decal,
              ck.FilterMode.Nearest,
              ck.MipmapMode.None,
            ),
          );
          const shader = effect.makeShaderWithChildren(values, children),
            paint = new ck.Paint();
          try {
            paint.setShader(shader);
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
      },
    );
    try {
      const info = {
        width: 1,
        height: 1,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      };
      close([...buffers.mask.readPixels(0, 0, info)], [128, 128, 1, 255]);
      close([...buffers.casters!.readPixels(0, 0, info)], [128, 128, 1, 255]);
      close([...buffers.albedo.readPixels(0, 0, info)], [100, 80, 60, 128]);
    } finally {
      buffers.albedo.delete();
      buffers.mask.delete();
      buffers.casters?.delete();
    }
  } finally {
    effect.delete();
    image.delete();
  }
  s.instances[0].lit = false;
  assert.notEqual(sceneBufferKey(fade), sceneBufferKey(resolveFrame(s, 0, { hour: 6.75 })));
  const textures = { pixels: row([100, 80, 60, 255]) };
  close([...render(s, textures, 6.75)], [100, 80, 60, 128]);
  assert.deepEqual([...render(s, textures, 0)], [0, 0, 0, 0]);
});

test('real shared Skia shader preserves daylight colors and applies night ambient', () => {
  const s = scene();
  const pixels = row([200, 100, 40, 255], white, [0, 80, 240, 255], [10, 20, 30, 255]);
  assert.deepEqual([...render(s, { pixels }, 12)], pixels.pixels);
  const night = render(s, { pixels }, 0);
  close(pixel(night, 0), [(200 * 8) / 255, (100 * 16) / 255, (40 * 32) / 255, 255]);
  assert.ok(pixel(night, 0)[0] < 10);
});

test('point light falls off in scene pixels and affects only selected instances', () => {
  const s = scene();
  s.ambient.night.intensity = 0;
  s.lights = [
    {
      id: 'test-light',
      instance: 'sprite',
      anchor: 'flame',
      color: '#ff8040',
      intensity: 1,
      radius: 2,
      softness: 1,
    },
  ];
  const pixels = row(white, white, white, white);
  const lit = render(s, { pixels }, 0);
  close(pixel(lit, 0), [100, (100 * 128) / 255, (100 * 64) / 255, 255]);
  const attenuation = 100 * Math.pow(0.5, 2.2);
  close(pixel(lit, 1), [attenuation, (attenuation * 128) / 255, (attenuation * 64) / 255, 255]);
  close(pixel(lit, 2), [0, 0, 0, 255]);
  s.instances.push({ id: 'excluded', asset: 'pixels', x: 4, y: 0 });
  s.size.width = 8;
  s.lights[0].radius = 20;
  s.lights[0].affects = ['sprite'];
  const selected = render(s, { pixels }, 0);
  assert.ok(pixel(selected, 3)[0] > 50);
  assert.deepEqual(pixel(selected, 4), [0, 0, 0, 255]);
  s.lights[0].enabled = false;
  assert.deepEqual(pixel(render(s, { pixels }, 0), 0), [0, 0, 0, 255]);
});

function effectFixture() {
  const s = scene(24);
  s.size.height = 24;
  s.assets.pixels.sourceSize.height = 24;
  s.assets.pixels.frames[0].rect.height = 24;
  s.assets.pixels.frames[0].anchors!.flame = { x: 12.5, y: 2.5 };
  s.ambient.night.intensity = 0;
  s.lights = [
    {
      id: 'effect',
      instance: 'sprite',
      anchor: 'flame',
      color: '#ffffff',
      intensity: 1,
      radius: 30,
      softness: 1,
      effect: { shape: 'beam', angle: 90, spread: 40 },
    },
  ];
  const textures = {
    pixels: { width: 24, height: 24, pixels: Array.from({ length: 24 * 24 }, () => white).flat() },
  };
  return { s, textures };
}

test('real Skia beam lights only its cone, rotates and keeps the emitter illuminated', () => {
  const { s, textures } = effectFixture();
  const down = render(s, textures, 0);
  assert.ok(pixel(down, 12, 9, 24)[0] > 50);
  assert.equal(pixel(down, 20, 3, 24)[0], 0);
  assert.equal(pixel(down, 12, 0, 24)[0], 0);
  assert.ok(pixel(down, 12, 2, 24)[0] > 95);
  s.lights[0].effect!.angle = 0;
  const right = render(s, textures, 0);
  assert.ok(pixel(right, 19, 2, 24)[0] > 50);
  assert.equal(pixel(right, 12, 9, 24)[0], 0);
});

test('real Skia water, canopy and caustics produce distinct moving patterns without painting above water', () => {
  const { s, textures } = effectFixture();
  s.lights[0].effect = { shape: 'water', angle: 90, aspect: 0.8, patternScale: 4, speed: 1 };
  const water = render(s, textures, 0),
    later = render(s, textures, 0, 750);
  assert.notDeepEqual(water, later, 'wave highlights move with the shared scene clock');
  assert.equal(pixel(water, 12, 0, 24)[0], 0, 'reflection does not extend above its origin');
  assert.ok(water.some((value, index) => index % 4 === 0 && value > 10));
  s.lights[0].effect = { shape: 'foliage', angle: 90, spread: 90, patternScale: 4, speed: 0.5 };
  const canopy = render(s, textures, 0);
  assert.notDeepEqual(canopy, render(s, textures, 0, 750));
  s.lights[0].effect = { shape: 'caustics', patternScale: 4, speed: 1 };
  const caustics = render(s, textures, 0);
  assert.notDeepEqual(caustics, canopy);
  assert.notDeepEqual(caustics, water);
  assert.notDeepEqual(caustics, render(s, textures, 0, 750));
  s.lights[0].affects = [];
  assert.ok(
    render(s, textures, 0).every((value, index) => (index % 4 === 3 ? value === 255 : value === 0)),
    'procedural styles obey layer targets',
  );
});

test('emission mask preserves only self-lit pixels through a fully dark ambient', () => {
  const s = scene();
  s.ambient.night.intensity = 0;
  s.assets.pixels.frames[0].emissiveImage = 'mask';
  const textures = {
    pixels: row([200, 100, 20, 255], white, white, white),
    mask: row([255, 255, 255, 255], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]),
  };
  const dark = render(s, textures, 0);
  assert.ok(
    pixel(dark, 0)[0] >= 200 && pixel(dark, 0)[1] > 100,
    'emission keeps its albedo and gains a soft boost',
  );
  assert.deepEqual(pixel(dark, 1), [0, 0, 0, 255]);
  delete s.assets.pixels.frames[0].emissiveImage;
  assert.deepEqual(pixel(render(s, textures, 0), 0), [0, 0, 0, 255]);
});

test('atlas crop, trim, scale and mirroring sample exact nearest pixels at the pivot', () => {
  const s = scene();
  s.size = { width: 12, height: 4 };
  const asset = s.assets.pixels;
  asset.sourceSize = { width: 7, height: 3 };
  asset.pivot = { x: 3, y: 3 };
  asset.frames[0].rect = { x: 1, y: 0, width: 3, height: 1 };
  asset.frames[0].trim = { x: 2, y: 1 };
  s.instances[0] = { id: 'sprite', asset: 'pixels', x: 5, y: 4, scale: 2 };
  const textures = {
    pixels: row([255, 0, 255, 255], [255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]),
  };
  const normal = render(s, textures);
  assert.deepEqual(pixel(normal, 2, 0, 12), [0, 0, 0, 0]);
  assert.deepEqual(pixel(normal, 3, 0, 12), [255, 0, 0, 255]);
  assert.deepEqual(pixel(normal, 4, 1, 12), [255, 0, 0, 255]);
  assert.deepEqual(pixel(normal, 5, 0, 12), [0, 255, 0, 255]);
  assert.deepEqual(pixel(normal, 7, 0, 12), [0, 0, 255, 255]);
  assert.deepEqual(pixel(normal, 9, 0, 12), [0, 0, 0, 0]);
  s.instances[0].flipX = true;
  const flipped = render(s, textures);
  // Pivot reflection moves the crop to x=1 and reverses its samples.
  assert.deepEqual(pixel(flipped, 0, 0, 12), [0, 0, 0, 0]);
  assert.deepEqual(pixel(flipped, 1, 0, 12), [0, 0, 255, 255]);
  assert.deepEqual(pixel(flipped, 3, 0, 12), [0, 255, 0, 255]);
  assert.deepEqual(pixel(flipped, 5, 0, 12), [255, 0, 0, 255]);
  assert.deepEqual(pixel(flipped, 7, 0, 12), [0, 0, 0, 0]);
});

test('bright lights preserve transparent edges and bound premultiplied color', () => {
  const s = scene();
  const pixels = row([250, 100, 20, 0], [100, 60, 20, 128], white, white);
  const daylight = render(s, { pixels });
  assert.deepEqual(pixel(daylight, 0), [0, 0, 0, 0]);
  close(pixel(daylight, 1), [100, 60, 20, 128], 2);
  s.lights = [
    {
      id: 'bright',
      instance: 'sprite',
      anchor: 'flame',
      color: '#ffffff',
      intensity: 20,
      radius: 100,
      softness: 1,
    },
  ];
  const lit = render(s, { pixels });
  assert.deepEqual(pixel(lit, 0), [0, 0, 0, 0]);
  assert.equal(pixel(lit, 1)[3], 128);
  assert.ok(
    pixel(lit, 1)
      .slice(0, 3)
      .every((channel) => channel > 220 && channel < 255),
    'shoulder retains highlight range instead of flat white',
  );
  s.ambient.day.intensity = 1e308;
  assert.throws(() => render(s, { pixels }), /Float32/);
});

test('display-resolution light is smooth inside a single crisp source pixel', () => {
  const s = scene();
  s.ambient.night.intensity = 0;
  s.lights = [
    {
      id: 'smooth',
      instance: 'sprite',
      anchor: 'flame',
      color: '#ffffff',
      intensity: 1,
      radius: 4,
      softness: 0.5,
    },
  ];
  const lit = render(s, { pixels: row(white, white, white, white) }, 0, 0, 3);
  const left = pixel(lit, 3, 1, 12)[0],
    middle = pixel(lit, 4, 1, 12)[0],
    right = pixel(lit, 5, 1, 12)[0];
  assert.ok(
    left > middle && middle > right,
    `one source pixel contains smooth lighting ${left}, ${middle}, ${right}`,
  );
});

test('white ambient with no lights preserves every albedo byte at display scale 3', () => {
  const s = scene();
  const colors = [
    [255, 0, 10, 255],
    [240, 222, 205, 255],
    [1, 80, 245, 255],
    [255, 255, 255, 255],
  ];
  const bytes = render(s, { pixels: row(...colors) }, 12, 0, 3);
  for (let x = 0; x < 12; x++)
    for (let y = 0; y < 3; y++) {
      assert.deepEqual(pixel(bytes, x, y, 12), colors[Math.floor(x / 3)]);
    }
});

test('all sixteen scene lights independently contribute in the real shader', () => {
  const s = scene();
  s.ambient.night.intensity = 0;
  s.lights = Array.from({ length: LIGHT_LIMIT }, (_, i) => ({
    id: `light-${i}`,
    instance: 'sprite',
    anchor: 'flame',
    color: '#ffffff',
    intensity: 0.03,
    radius: 10,
    softness: 0.5,
  }));
  const textures = { pixels: row(white, white, white, white) };
  const all = render(s, textures, 0);
  for (const light of s.lights) {
    light.enabled = false;
    const without = render(s, textures, 0);
    assert.ok(pixel(without, 0)[0] < pixel(all, 0)[0], `${light.id} contributes`);
    light.enabled = true;
  }
  const uniforms = lightingUniforms(resolveFrame(s, 0), 3, s.post);
  assert.equal(uniforms.lightCount, 16);
  assert.equal(packLightingUniforms(uniforms).length, 653);
});

test('halo illuminates empty space while affects excludes covered receivers', () => {
  const s = scene(2);
  s.size.width = 5;
  s.ambient.night.intensity = 0;
  s.post = { halo: 1 };
  s.instances.push({ id: 'excluded', asset: 'pixels', x: 3, y: 0 });
  s.lights = [
    {
      id: 'halo',
      instance: 'sprite',
      anchor: 'flame',
      color: '#ff8040',
      intensity: 1,
      radius: 12,
      softness: 0.5,
      affects: ['sprite'],
    },
  ];
  const textures = { pixels: row(white, white) };
  const bytes = render(s, textures, 0);
  assert.ok(pixel(bytes, 2)[0] > 0 && pixel(bytes, 2)[3] > 0, 'empty pixel contains visible halo');
  assert.deepEqual(pixel(bytes, 3), [0, 0, 0, 255], 'excluded sprite also excludes additive halo');
  s.lights[0].affects = [];
  assert.deepEqual(pixel(render(s, textures, 0), 2), [0, 0, 0, 0], 'empty target list disables halo');
});

test('owner IDs cross arithmetic word boundaries and target all 255 supported instances', () => {
  const s = scene(1);
  s.size.width = 255;
  s.ambient.night.intensity = 0;
  s.instances = Array.from({ length: 255 }, (_, i) => ({ id: `owner-${i}`, asset: 'pixels', x: i, y: 0 }));
  s.lights = [
    {
      id: 'targets',
      instance: 'owner-0',
      anchor: 'flame',
      color: '#ffffff',
      intensity: 1,
      radius: 1000,
      softness: 0.5,
      affects: [...s.instances.slice(0, 17).map((instance) => instance.id), 'owner-254'],
    },
  ];
  const textures = { pixels: row(white) };
  const selected = render(s, textures, 0);
  for (const x of [0, 15, 16, 254]) assert.ok(pixel(selected, x)[0] > 0, `owner ${x + 1} receives`);
  for (const x of [17, 253]) assert.deepEqual(pixel(selected, x), [0, 0, 0, 255], `owner ${x + 1} excluded`);
  s.lights[0].affects = s.instances.map((instance) => instance.id);
  const all = render(s, textures, 0);
  for (let x = 0; x < 255; x++) assert.ok(pixel(all, x)[0] > 0, `all-target owner ${x + 1}`);
});

test('transparent upper sprite pixels retain lower owner and emission', () => {
  const s = scene(2);
  s.ambient.night.intensity = 0;
  s.assets.pixels.frames[0].emissiveImage = 'emission';
  s.assets.overlay = structuredClone(s.assets.pixels);
  s.assets.overlay.frames[0].image = 'overlay';
  delete s.assets.overlay.frames[0].emissiveImage;
  s.instances.push({ id: 'upper', asset: 'overlay', x: 0, y: 0, z: 2 });
  s.lights = [
    {
      id: 'lower',
      instance: 'sprite',
      anchor: 'flame',
      color: '#ffffff',
      intensity: 0.2,
      radius: 10,
      softness: 0.5,
      affects: ['sprite'],
    },
  ];
  const bytes = render(
    s,
    {
      pixels: row([200, 100, 20, 255], white),
      emission: row([0, 0, 0, 255], [0, 0, 0, 0]),
      overlay: row([255, 255, 255, 0], white),
    },
    0,
  );
  assert.ok(pixel(bytes, 0)[0] >= 200, 'transparent upper pixel retains lower emission');
  assert.deepEqual(pixel(bytes, 1), [0, 0, 0, 255], 'opaque upper pixel replaces lower ownership');
});

test('old scene JSON without post validates and renders unchanged albedo', () => {
  const s = scene();
  delete s.post;
  const old = validateScene(JSON.parse(JSON.stringify(s)));
  assert.equal(old.post, undefined);
  const textures = { pixels: row([255, 255, 255, 255], white, white, white) };
  assert.deepEqual([...render(old, textures)], textures.pixels.pixels);
});

test('buffer cache ignores light clocks but invalidates draws, visibility and z order', () => {
  const s = scene();
  s.lights = [
    {
      id: 'clock',
      instance: 'sprite',
      anchor: 'flame',
      color: '#ffffff',
      intensity: 1,
      radius: 10,
      softness: 0.5,
      flicker: 1,
      effect: { shape: 'point', drift: 3, pulse: 0.5 },
    },
  ];
  const before = sceneBufferKey(resolveFrame(s, 0));
  assert.equal(sceneBufferKey(resolveFrame(s, 500)), before);
  s.instances[0].x++;
  assert.notEqual(sceneBufferKey(resolveFrame(s, 500)), before);
  s.instances[0].x--;
  s.instances[0].visible = false;
  assert.notEqual(sceneBufferKey(resolveFrame(s, 0)), before);
  s.instances[0].visible = true;
  s.instances.push({ id: 'upper', asset: 'pixels', x: 0, y: 0, z: 1 });
  const sorted = sceneBufferKey(resolveFrame(s, 0));
  s.instances[0].z = 2;
  assert.notEqual(sceneBufferKey(resolveFrame(s, 0)), sorted);
});

test('optional post controls vignette and exposure through the real shader', () => {
  const s = scene(12);
  s.size.height = 12;
  s.assets.pixels.sourceSize.height = 12;
  s.assets.pixels.frames[0].rect.height = 12;
  const textures = {
    pixels: { width: 12, height: 12, pixels: Array.from({ length: 144 }, () => white).flat() },
  };
  const original = render(s, textures);
  s.post = { halo: 0, exposure: 0.5, vignette: 1 };
  const processed = render(s, textures);
  assert.ok(pixel(processed, 0, 0, 12)[0] < pixel(processed, 6, 6, 12)[0], 'vignette softens corners');
  assert.ok(pixel(processed, 6, 6, 12)[0] < pixel(original, 6, 6, 12)[0], 'exposure scales scene');
});

test('optional night exposure lifts lit details without flattening black or repainting the sky; noon stays identical', () => {
  const s = scene(3);
  s.ambient = {
    day: { color: '#ffffff', intensity: 0.5 },
    dusk: { color: '#ffffff', intensity: 0.5 },
    night: { color: '#ffffff', intensity: 0.5 },
  };
  const textures = { pixels: row([0, 0, 0, 255], [80, 100, 120, 255], [160, 180, 200, 255]) };
  const noon = render(s, textures, 12),
    dusk = render(s, textures, 18),
    night = render(s, textures, 22);
  s.post!.nightExposure = 1.5;
  assert.deepEqual(render(s, textures, 12), noon);
  assert.deepEqual(render(s, textures, 18), dusk);
  const lifted = render(s, textures, 22);
  assert.deepEqual(pixel(lifted, 0), [0, 0, 0, 255], 'black remains black');
  assert.ok(pixel(lifted, 1)[1] > pixel(night, 1)[1]);
  assert.ok(
    pixel(lifted, 2)[1] - pixel(lifted, 1)[1] >= pixel(night, 2)[1] - pixel(night, 1)[1],
    'midtone contrast is retained',
  );
  s.instances[0].lit = false;
  assert.deepEqual(
    [...render(s, textures, 22)],
    textures.pixels.pixels,
    'unlit painted sky bypasses night exposure',
  );
  for (const nightExposure of [-1, NaN, Infinity])
    assert.throws(() => validateScene({ ...s, post: { nightExposure } }), /nightExposure/);
});

test('night exposure shares the smooth sky transition at 19:00, 21:00 and 05:00', () => {
  const s = scene(1),
    post = { exposure: 0.9, nightExposure: 2.2 };
  const at = (hour: number) => lightingUniforms(resolveFrame(s, 0, { hour }), 1, post).post[2];
  for (const hour of [19, 21, 5]) {
    assert.ok(Math.abs(at(hour) - (0.9 + 1.3 * skyWeights(hour).night)) < 1e-12);
    assert.ok(Math.abs(at(hour + 1 / 60) - at(hour - 1 / 60)) < 0.1, `no exposure jump at ${hour}`);
  }
  assert.equal(at(12), 0.9);
  assert.equal(at(18), 0.9);
  assert.equal(at(22), 2.2);
  assert.ok(at(19) < at(21));
  assert.ok(at(5) > at(6));
});

function shadowFixture() {
  const s = scene(48);
  s.size.height = 32;
  s.assets.pixels.sourceSize.height = 32;
  s.assets.pixels.frames[0].rect.height = 32;
  s.assets.pixels.frames[0].anchors!.flame = { x: 10.5, y: 6.5 };
  s.instances[0].castShadow = false;
  s.assets.caster = {
    sourceSize: { width: 6, height: 12 },
    pivot: { x: 3, y: 12 },
    frames: [
      { image: 'caster', rect: { x: 0, y: 0, width: 6, height: 12 }, trim: { x: 0, y: 0 }, durationMs: 100 },
    ],
  };
  s.instances.push({ id: 'caster', asset: 'caster', x: 24, y: 20, z: 1 });
  s.ambient = { day: { color: '#ffffff', intensity: 0.1 }, night: { color: '#ffffff', intensity: 0.1 } };
  s.post = { halo: 0, shadowStrength: 0.9, shadowSoftness: 0, rim: 0 };
  s.lights = [
    {
      id: 'key',
      instance: 'sprite',
      anchor: 'flame',
      color: '#ffffff',
      intensity: 1,
      radius: 100,
      softness: 0,
      shadows: true,
      side: 'back',
    },
  ];
  const textures = {
    pixels: { width: 48, height: 32, pixels: Array.from({ length: 48 * 32 }, () => white).flat() },
    caster: { width: 6, height: 12, pixels: Array.from({ length: 72 }, () => white).flat() },
  };
  return { s, textures };
}
function shadowDifference(s: Scene, textures: Record<string, Texture>) {
  const on = render(s, textures);
  const off = render({ ...s, lights: s.lights.map((light) => ({ ...light, shadows: false })) }, textures);
  return { on, off, dark: (x: number, y: number) => pixel(off, x, y, 48)[0] - pixel(on, x, y, 48)[0] };
}

test('GPU shader ground projection falls away from a back light and flips with it', () => {
  const { s, textures } = shadowFixture();
  let d = shadowDifference(s, textures);
  assert.ok(d.dark(29, 22) > 20, 'shadow to the right of a left light');
  assert.equal(d.dark(17, 22), 0, 'no shadow toward the light');
  s.assets.pixels.frames[0].anchors!.flame.x = 38.5;
  d = shadowDifference(s, textures);
  assert.ok(d.dark(18, 22) > 20, 'shadow flips to left');
  assert.equal(d.dark(30, 22), 0);
});

test('lower directional elevation lengthens the projected silhouette', () => {
  const { s, textures } = shadowFixture();
  s.lights = [
    {
      id: 'sun',
      type: 'directional',
      angle: 180,
      elevation: 60,
      color: '#ffffff',
      intensity: 1,
      softness: 0,
      shadows: true,
    },
  ];
  const extent = () => {
    const d = shadowDifference(s, textures);
    let far = 0;
    for (let y = 20; y < 25; y++) for (let x = 24; x < 48; x++) if (d.dark(x, y) > 8) far = Math.max(far, x);
    return far;
  };
  const high = extent();
  s.lights[0].elevation = 20;
  assert.ok(extent() > high + 8, 'low source casts a longer ground shadow');
});

test('front raymarch darkens the backdrop behind a caster, never the caster itself', () => {
  const { s, textures } = shadowFixture();
  s.lights[0].side = 'front';
  const d = shadowDifference(s, textures);
  assert.ok(d.dark(33, 17) > 20, 'backdrop receiver is occluded');
  assert.equal(d.dark(24, 12), 0, 'same-owner samples cannot self-shadow');
  s.instances[1].castShadow = false;
  assert.equal(shadowDifference(s, textures).dark(33, 17), 0, 'opted-out silhouette does not occlude');
});

test('rim brightens the caster edge facing a back light more than its interior', () => {
  const { s, textures } = shadowFixture();
  s.lights[0].shadows = false;
  s.post!.rim = 0.6;
  const bytes = render(s, textures);
  assert.ok(pixel(bytes, 21, 13, 48)[0] > pixel(bytes, 24, 13, 48)[0] + 25);
  s.lights[0].side = 'front';
  const front = render(s, textures);
  s.post!.rim = 0;
  const without = render(s, textures);
  assert.ok(pixel(front, 21, 13, 48)[0] - pixel(without, 21, 13, 48)[0] < 25, 'front rim is weak');
});

test('sun and moon cycles illuminate opposite halves of the day through real shaders', () => {
  const { s, textures } = shadowFixture();
  s.ambient.day.intensity = 0;
  s.ambient.night.intensity = 0;
  s.lights = [
    {
      id: 'sky',
      type: 'directional',
      angle: 270,
      elevation: 45,
      color: '#ffffff',
      intensity: 1,
      softness: 0.5,
      cycle: 'sun',
    },
  ];
  assert.equal(pixel(render(s, textures, 0), 0)[0], 0);
  assert.ok(pixel(render(s, textures, 12), 0)[0] > 90);
  s.lights[0].cycle = 'moon';
  assert.ok(pixel(render(s, textures, 0), 0)[0] > 90);
  assert.equal(pixel(render(s, textures, 12), 0)[0], 0);
});

test('four shadow channels select stable strongest lights and retain independent visibility', () => {
  const { s, textures } = shadowFixture();
  s.lights = Array.from({ length: 6 }, (_, i) => ({
    ...s.lights[0],
    id: 'light-' + i,
    intensity: 0.1 * (i + 1),
  }));
  const resolved = resolveFrame(s, 0);
  assert.deepEqual(
    selectShadowLights(resolved).map((light) => light.id),
    ['light-5', 'light-4', 'light-3', 'light-2'],
  );
  const u = lightingUniforms(resolved);
  assert.deepEqual(
    u.shadowOptions.slice(0, 6).map((value) => value[0]),
    [-1, -1, 3, 2, 1, 0],
  );
  assert.ok(shadowDifference(s, textures).dark(29, 22) > 20, 'RGBA including alpha all carry occlusion');
});

test('shadow key ignores display, unshadowed light clocks and post rim; tracks all shadow inputs', () => {
  const { s } = shadowFixture();
  s.lights[0].flicker = 0.5;
  s.lights.push({ ...s.lights[0], id: 'fill', shadows: false });
  const key = () => shadowBufferKey(resolveFrame(s, 0), s.post),
    original = key();
  assert.equal(
    shadowBufferKey(resolveFrame(s, 500), s.post),
    original,
    'flicker does not move shadows or reorder the cap',
  );
  s.lights[1].radius = 300;
  s.post!.rim = 1;
  assert.equal(key(), original);
  for (const mutate of [
    () => {
      s.hour++;
    },
    () => {
      s.lights[0].softness = 0.5;
    },
    () => {
      s.instances[1].x++;
    },
    () => {
      s.instances[1].groundY = 10;
    },
    () => {
      s.instances[1].castShadow = false;
    },
    () => {
      s.post!.shadowStrength = 0.5;
    },
    () => {
      s.post!.shadowSoftness = 0.8;
    },
  ]) {
    const before = key();
    mutate();
    assert.notEqual(key(), before);
  }
});

test('old scenes render byte-identically to the frozen original shader, including effects and alpha', () => {
  const { s, textures } = effectFixture();
  const compare = () =>
    assert.deepEqual(render(s, textures, 0, 375, 3), render(s, textures, 0, 375, 3, true));
  compare();
  for (const shape of ['point', 'foliage', 'water', 'caustics'] as const) {
    s.lights[0].effect = { shape, angle: 90, speed: 0.8, patternScale: 5 };
    compare();
  }
  textures.pixels.pixels[3] = 128;
  textures.pixels.pixels[7] = 0;
  s.post = { vignette: 0.3, halo: 1, exposure: 0.85 };
  compare();
});

test('directional, caster and post fields validate, round-trip and retain the v1 defaults', () => {
  const { s } = shadowFixture();
  s.lights = [
    {
      id: 'sun',
      type: 'directional',
      angle: 270,
      elevation: 35,
      color: '#ffe0aa',
      intensity: 1,
      softness: 0.4,
      shafts: 0.3,
      cycle: 'sun',
      shadows: true,
    },
  ];
  s.instances[1].groundY = 11;
  assert.deepEqual(validateScene(JSON.parse(JSON.stringify(s))), s);
  for (const patch of [
    { angle: NaN },
    { elevation: -1 },
    { elevation: 91 },
    { shafts: 2 },
    { cycle: 'dawn' },
    { shadows: 1 },
    { side: 'left' },
    { instance: 'sprite' },
    { anchor: 'flame' },
    { type: 'spot' },
  ]) {
    const bad = structuredClone(s);
    Object.assign(bad.lights[0], patch);
    assert.throws(() => validateScene(bad), /lights/);
  }
  for (const patch of [{ castShadow: 1 }, { groundY: -1 }, { groundY: 13 }]) {
    const bad = structuredClone(s);
    Object.assign(bad.instances[1], patch);
    assert.throws(() => validateScene(bad), /instances/);
  }
  for (const key of ['shadowStrength', 'shadowSoftness', 'rim']) {
    const bad = structuredClone(s);
    (bad.post as Record<string, unknown>)[key] = 2;
    assert.throws(() => validateScene(bad), /post/);
  }
  const loaded = validateScene(JSON.parse(JSON.stringify(s)));
  const morning = resolveFrame(loaded, 0, { hour: 7 }).lights[0],
    noon = resolveFrame(loaded, 0, { hour: 12 }).lights[0],
    evening = resolveFrame(loaded, 0, { hour: 17 }).lights[0];
  assert.ok(morning.angle! < noon.angle! && noon.angle! < evening.angle!, 'east to west arc');
  assert.ok(parseInt(morning.color.slice(5), 16) < parseInt(noon.color.slice(5), 16), 'warms near horizon');
  assert.equal(resolveFrame(loaded, 0, { hour: 18 }).lights[0].intensity, 0);
});

test('caster ground projection retains atlas crops, mirroring and multiple contact lines', () => {
  const { s, textures } = shadowFixture();
  s.assets.caster.sourceSize.width = 8;
  s.assets.caster.frames[0].rect = { x: 1, y: 0, width: 4, height: 12 };
  s.assets.caster.frames[0].trim.x = 2;
  s.instances[1].flipX = true;
  s.instances[1].scale = 2;
  s.instances[1].y = 18;
  s.instances.push({ ...s.instances[1], id: 'second', x: 8, y: 25, scale: 1, flipX: false });
  const d = shadowDifference(s, textures);
  assert.ok(d.dark(27, 21) > 10, 'scaled mirrored crop projects');
  assert.ok(d.dark(10, 26) > 10, 'second caster uses its own contact line');
});

test('directional shafts use cached caster gaps even with ground shadows disabled', () => {
  const { s, textures } = shadowFixture();
  s.lights = [
    {
      id: 'sky',
      type: 'directional',
      angle: 180,
      elevation: 45,
      color: '#ffffff',
      intensity: 1,
      softness: 0,
      shafts: 1,
      shadows: false,
    },
  ];
  s.post!.halo = 1;
  const shafts = render(s, textures);
  s.instances[1].castShadow = false;
  const clear = render(s, textures);
  assert.ok(
    pixel(shafts, 35, 15, 48)[0] < pixel(clear, 35, 15, 48)[0],
    'occluded shaft is dimmer than the gap',
  );
});

test('cool slanted moon shafts remain visible with halo disabled and no casters, and vanish by day', () => {
  const s = scene(64);
  s.size.height = 48;
  s.assets.pixels.sourceSize.height = 48;
  s.assets.pixels.frames[0].rect.height = 48;
  s.instances[0].castShadow = false;
  s.ambient = { day: { color: '#ffffff', intensity: 0.5 }, night: { color: '#91afe6', intensity: 0.2 } };
  s.lights = [
    {
      id: 'moon',
      type: 'directional',
      cycle: 'moon',
      angle: 270,
      elevation: 28,
      color: '#afcaff',
      intensity: 0.12,
      softness: 0.45,
      shafts: 0.5,
      shadows: true,
    },
  ];
  const selected = new Uint8Array(64 * 48);
  for (let y = 2; y < 6; y++) for (const x of [0, 18, 36, 54]) selected.fill(255, y * 64 + x, y * 64 + x + 7);
  s.lights[0].shaftOpening = {
    shape: selectionFromPixels(64, 48, selected),
    planes: [{ y: 47 }],
    haze: 1,
    skyTint: false,
  };
  const textures = {
    pixels: {
      width: 64,
      height: 48,
      pixels: Array.from({ length: 64 * 48 }, () => [80, 80, 80, 255]).flat(),
    },
  };
  const night = render(s, textures, 22),
    day = render(s, textures, 12);
  s.lights[0].shafts = 0;
  const noShafts = render(s, textures, 22);
  assert.deepEqual(render(s, textures, 12), day);
  const energy = (x: number, y: number) => pixel(night, x, y, 64)[2] - pixel(noShafts, x, y, 64)[2];
  const values = Array.from({ length: 64 }, (_, x) => energy(x, 8));
  assert.ok(Math.max(...values) >= 4, 'visible calm haze without enabling point halos');
  assert.ok(Math.max(...values) > Math.min(...values) + 2, 'beams have gaps');
  const peak = values.indexOf(Math.max(...values));
  assert.ok(pixel(night, peak, 8, 64)[2] > pixel(night, peak, 8, 64)[0], 'moon color stays blue');
  // At 22:00 the source leans left; rays travel right as they descend.
  let bestShift = 0,
    bestError = Infinity;
  for (let shift = -10; shift <= 10; shift++) {
    let error = 0;
    for (let x = 12; x < 52; x++) error += Math.abs(energy(x, 8) - energy(x + shift, 20));
    if (error < bestError) {
      bestError = error;
      bestShift = shift;
    }
  }
  assert.ok(bestShift > 0, `beams slant with the resolved moon direction: ${bestShift}`);
  s.lights[0].shafts = 1;
  s.lights[0].shaftOpening!.haze = 1.65;
  s.lights[0].shaftOpening!.tint = '#c1d9ff';
  const perceptual = render(s, textures, 22);
  const brightness = (bytes: Uint8Array, x: number) => {
    const i = (8 * 64 + x) * 4;
    return (bytes[i] * 0.2126 + bytes[i + 1] * 0.7152 + bytes[i + 2] * 0.0722) / 255;
  };
  const peakLift = Math.max(
    ...Array.from({ length: 64 }, (_, x) => brightness(perceptual, x) - brightness(noShafts, x)),
  );
  assert.ok(peakLift >= 0.08 && peakLift <= 0.14, `visible sRGB beam lift: ${peakLift}`);
});

test('legacy directional shafts keep their original post.halo behavior unless aperture shafts are enabled', () => {
  const { s, textures } = shadowFixture();
  s.lights = [
    {
      id: 'sky',
      type: 'directional',
      angle: 180,
      elevation: 45,
      color: '#ffffff',
      intensity: 1,
      softness: 0,
      shafts: 1,
      shadows: false,
    },
  ];
  s.post!.halo = 0;
  const off = render(s, textures);
  s.lights[0].shafts = 0;
  assert.deepEqual(render(s, textures), off);
  s.lights[0].shafts = 1;
  s.post!.halo = 1;
  assert.notDeepEqual(render(s, textures), off);
});

test('directional aperture shafts validate and round-trip without changing the source lighting cycle', () => {
  const s = scene(4),
    shape = { width: 4, height: 1, runs: [0, 1, 2, 1] };
  s.lights = [
    {
      id: 'moon',
      type: 'directional',
      angle: 267,
      elevation: 28,
      color: '#afcaff',
      intensity: 0.12,
      softness: 0.45,
      shafts: 0.5,
      cycle: 'moon',
    },
  ];
  const original = [9, 12, 18, 22].map((hour) => resolveFrame(s, 0, { hour }).lights[0]);
  s.lights[0].shaftOpening = { shape, planes: [{ y: 1 }], haze: 1, skyTint: false };
  assert.deepEqual(validateScene(JSON.parse(JSON.stringify(s))), s);
  s.lights[0].shaftOpening.tint = '#598fff';
  const tinted = resolveFrame(s, 0, { hour: 22 });
  assert.equal(tinted.lights.find((light) => light.id === 'moon:shafts')!.color, '#598fff');
  assert.equal(
    tinted.lights.find((light) => light.id === 'moon')!.color,
    original[3].color,
    'atmospheric tint leaves source/actors unchanged',
  );
  for (const [i, hour] of [9, 12, 18, 22].entries()) {
    const frame = resolveFrame(s, 0, { hour }),
      source = frame.lights.find((light) => light.id === 'moon')!;
    assert.equal(source.angle, original[i].angle);
    assert.equal(source.intensity, original[i].intensity);
    assert.equal(
      frame.lights.some((light) => light.opening),
      hour === 22,
    );
  }
  for (const shaftOpening of [
    { shape: { ...shape, width: 5 }, planes: [{ y: 1 }] },
    { shape, planes: [] },
    { shape, planes: [{ y: 1 }], haze: 3 },
    { shape, planes: [{ y: 1 }], tint: 'blue' },
  ]) {
    assert.throws(() => validateScene({ ...s, lights: [{ ...s.lights[0], shaftOpening }] }), /shaftOpening/);
  }
  assert.throws(
    () =>
      validateScene({
        ...s,
        lights: [{ ...s.lights[0], type: 'opening', opening: s.lights[0].shaftOpening }],
      }),
    /shaftOpening/,
  );
});

test('elevation also lengthens a straight-overhead directional ground shadow', () => {
  const { s, textures } = shadowFixture();
  s.lights = [
    {
      id: 'sky',
      type: 'directional',
      angle: 270,
      elevation: 60,
      color: '#ffffff',
      intensity: 1,
      softness: 0,
      shadows: true,
    },
  ];
  const extent = () => {
    const d = shadowDifference(s, textures);
    let far = 20;
    for (let y = 20; y < 32; y++) if (d.dark(24, y) > 8) far = y;
    return far;
  };
  const high = extent();
  s.lights[0].elevation = 20;
  assert.ok(extent() > high + 4);
});

test('a trimmed silhouette above its contact line still projects at the correct height', () => {
  const { s, textures } = shadowFixture();
  s.assets.caster.sourceSize.height = 20;
  s.assets.caster.pivot.y = 20;
  s.instances[1].y = 20;
  s.lights = [
    {
      id: 'sky',
      type: 'directional',
      angle: 180,
      elevation: 45,
      color: '#ffffff',
      intensity: 1,
      softness: 0,
      shadows: true,
    },
  ];
  const d = shadowDifference(s, textures);
  assert.ok(d.dark(42, 25) > 10, 'source top reaches its projected shadow, despite trimmed feet');
  assert.equal(d.dark(24, 20), 0, 'transparent space below the crop stays transparent in the projection');
});

test('linear display filtering cannot bleed a caster own shadow onto any of its edge pixels', () => {
  const { s, textures } = shadowFixture();
  for (const side of ['front', 'back'] as const) {
    s.lights[0].side = side;
    s.lights[0].shadows = true;
    const on = render(s, textures, s.hour, 0, 3);
    s.lights[0].shadows = false;
    const off = render(s, textures, s.hour, 0, 3);
    for (let y = 8 * 3; y < 20 * 3; y++)
      for (let x = 21 * 3; x < 27 * 3; x++)
        assert.deepEqual(pixel(on, x, y, 144), pixel(off, x, y, 144), side + ' caster edge ' + x + ',' + y);
  }
});
