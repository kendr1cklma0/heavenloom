import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolveFrame, selectionFromPixels, type Scene } from '../src/index.ts';
import { DISPLAY_SHADERS, displayShader } from '../src/displayShader.ts';
import { LIGHTING_SKSL, lightingUniforms, packLightingUniforms } from '../src/lighting.ts';
import { packArtUniforms } from '../src/artLighting.ts';
import { bounceUniforms } from '../src/bounce.ts';
import { renderCanvasKitFrame, canvasKitSourcePixels } from '../src/canvaskit.ts';
const require = createRequire(import.meta.url),
  ck = await require('canvaskit-wasm')({
    wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
  });
const street = JSON.parse(
  readFileSync(new URL('./fixtures/street-lantern.scene.json', import.meta.url), 'utf8'),
) as Scene;
test('a plain street scene has an exact legacy shader and no opening/bounce uniforms or child textures', () => {
  const frame = resolveFrame(street, 100),
    variant = displayShader(frame, street.post);
  assert.equal(variant, 'legacy');
  assert.equal(DISPLAY_SHADERS[variant], LIGHTING_SKSL);
  for (const needle of ['openingMap', 'patchBounce', 'hazeDepth', 'paintMask', 'skyTint'])
    assert.ok(!DISPLAY_SHADERS[variant].includes(needle));
  street.lights = street.lights.map((light) => ({ ...light, shadows: false, shafts: 0 }));
  assert.equal(displayShader(resolveFrame(street, 200), street.post), 'legacy-unshadowed');
  assert.ok(!DISPLAY_SHADERS['legacy-unshadowed'].includes('shadowMap'));
});
test('all static variants compile; disabled features have no GPU function/child or bounce uniform block', () => {
  for (const [name, code] of Object.entries(DISPLAY_SHADERS)) {
    const errors: string[] = [];
    const effect = ck.RuntimeEffect.Make(code, (error: string) => errors.push(error));
    assert.ok(effect, name + ': ' + errors.join('\n'));
    effect.delete();
  }
  const scene = structuredClone(street),
    pixels = new Uint8Array(scene.size.width * scene.size.height);
  pixels.fill(255, 100, 120);
  scene.lights = [
    {
      id: 'opening',
      type: 'opening',
      color: '#ffffff',
      intensity: 1,
      softness: 0,
      opening: {
        shape: selectionFromPixels(scene.size.width, scene.size.height, pixels),
        planes: [{ y: 330 }],
        bounce: 0,
        hazeDepth: 0,
      },
    },
  ];
  let frame = resolveFrame(scene, 0),
    variant = displayShader(frame, scene.post);
  assert.equal(variant, 'art-unshadowed');
  assert.ok(!DISPLAY_SHADERS[variant].includes('patchBounce'));
  const masked = { ...scene, lights: [], post: { contrast: 0.9 } },
    maskFrame = resolveFrame(masked, 0);
  assert.equal(displayShader(maskFrame, masked.post), 'mask-unshadowed');
  for (const token of ['openingMap', 'dustMote', 'patchBounce', 'skyColor'])
    assert.ok(!DISPLAY_SHADERS['mask-unshadowed'].includes(token));
  for (const bounce of [0, 0.35]) {
    scene.lights[0].opening!.bounce = bounce;
    frame = resolveFrame(scene, 0);
    variant = displayShader(frame, scene.post);
    const effect = ck.RuntimeEffect.Make(DISPLAY_SHADERS[variant]);
    assert.equal(
      effect.getUniformFloatCount(),
      packLightingUniforms(lightingUniforms(frame, 1, scene.post)).length +
        packArtUniforms(frame, scene.post).length,
    );
    effect.delete();
  }
  const body = DISPLAY_SHADERS.bounce.split('float3 patchBounce(')[1].split('float artHash')[0];
  assert.ok(!body.includes('.eval('), 'bounce only evaluates analytic falloff, never textures');
});
test('CPU bounce constants tint diffuse energy with unlit source color and stay off for a dark/reach-blocked patch', () => {
  const scene = structuredClone(street),
    selected = new Uint8Array(268 * 360);
  for (let y = 4; y < 10; y++) for (let x = 80; x < 100; x++) selected[y * 268 + x] = 255;
  scene.lights = [
    {
      id: 'opening',
      type: 'opening',
      color: '#ffffff',
      intensity: 2,
      softness: 0,
      opening: {
        shape: selectionFromPixels(268, 360, selected),
        planes: [{ y: 330 }],
        followSky: false,
        bounce: 0.5,
      },
    },
  ];
  const frame = resolveFrame(scene, 0),
    light = frame.lights[0],
    make = (color: number[]) => ({
      width: 268,
      height: 360,
      data: Uint8Array.from(Array.from({ length: 268 * 360 }, () => color).flat()),
    });
  const red = bounceUniforms(frame, light, { street: make([200, 50, 20, 255]) })[0];
  assert.ok(red.energy[0] > red.energy[1] * 3);
  assert.ok(red.energy[1] > red.energy[2]);
  assert.deepEqual(
    bounceUniforms(frame, { ...light, intensity: 0 }, { street: make([200, 50, 20, 255]) })[0].energy,
    [0, 0, 0],
  );
  frame.lightMask = { image: 'paint', reach: true };
  assert.deepEqual(
    bounceUniforms(frame, light, { street: make([200, 50, 20, 255]), paint: make([0, 0, 0, 255]) })[0].energy,
    [0, 0, 0],
  );
});

test('CPU bounce taps match real composited albedo through a mirrored atlas crop and translucent receiver; source reads cache once', () => {
  const width = 32,
    height = 40,
    selected = new Uint8Array(width * height);
  for (let y = 2; y < 6; y++) for (let x = 12; x < 18; x++) selected[y * width + x] = 255;
  const scene: Scene = {
    heavenloom: 1,
    id: 'taps',
    size: { width, height },
    hour: 12,
    ambient: { day: { color: '#ffffff', intensity: 1 }, night: { color: '#ffffff', intensity: 1 } },
    assets: {
      bg: {
        sourceSize: { width, height },
        pivot: { x: 0, y: 0 },
        frames: [
          { image: 'bg', rect: { x: 32, y: 0, width, height }, trim: { x: 0, y: 0 }, durationMs: 1000 },
        ],
      },
      actor: {
        sourceSize: { width: 4, height: 4 },
        pivot: { x: 0, y: 0 },
        frames: [
          {
            image: 'actor',
            rect: { x: 0, y: 0, width: 4, height: 4 },
            trim: { x: 0, y: 0 },
            durationMs: 1000,
          },
        ],
      },
    },
    instances: [
      { id: 'bg', asset: 'bg', x: 32, y: 0, flipX: true, castShadow: false },
      { id: 'actor', asset: 'actor', x: 14, y: 22, z: 1 },
    ],
    lights: [
      {
        id: 'opening',
        type: 'opening',
        color: '#ffffff',
        intensity: 1,
        softness: 0,
        opening: {
          shape: selectionFromPixels(width, height, selected),
          planes: [{ y: 22, depth: 1 }],
          followSky: false,
          bounce: 1,
        },
      },
    ],
  };
  const bg = {
      width: 64,
      height,
      data: Uint8Array.from(
        Array.from({ length: 64 * height }, (_, i) => [(i % 64) * 3, Math.floor(i / 64) * 5, 40, 255]).flat(),
      ),
    },
    actor = {
      width: 4,
      height: 4,
      data: Uint8Array.from(Array.from({ length: 16 }, () => [50, 170, 200, 128]).flat()),
    };
  const info = (w: number, h: number) => ({
    width: w,
    height: h,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  });
  const images = {
    bg: ck.MakeImage(info(64, height), bg.data, 64 * 4),
    actor: ck.MakeImage(info(4, 4), actor.data, 16),
  };
  let reads = 0;
  const original = images.bg.readPixels.bind(images.bg);
  images.bg.readPixels = (...args: any[]) => {
    reads++;
    return original(...args);
  };
  const frame = resolveFrame(scene, 0),
    plane = bounceUniforms(frame, frame.lights[0], { bg, actor })[0],
    output = renderCanvasKitFrame(ck, { ...frame, lights: [] }, images);
  try {
    const bytes = output.readPixels(0, 0, info(width, height)),
      halfWidth = plane.geometry[2] / 0.4,
      offset = Math.min(halfWidth * 0.55, 40),
      taps = [plane.geometry[0], plane.geometry[0] - offset, plane.geometry[0] + offset];
    for (let c = 0; c < 3; c++) {
      const mean =
        taps.reduce(
          (sum, x) => sum + bytes[(Math.floor(plane.geometry[1]) * width + Math.floor(x)) * 4 + c] / 255,
          0,
        ) / 3;
      assert.ok(
        Math.abs(plane.energy[c] / 0.02 - mean) < 1 / 255,
        'CPU source tap disagrees with GPU albedo',
      );
    }
    canvasKitSourcePixels(ck, images);
    canvasKitSourcePixels(ck, images);
    assert.equal(reads, 1, 'decoded source is read once, not once per animation frame');
  } finally {
    output.delete();
    images.bg.delete();
    images.actor.delete();
  }
});
