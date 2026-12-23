import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolveFrame, selectionFromPixels, type Scene, type LightEffect } from '../src/index.ts';
import { renderCanvasKitFrame } from '../src/canvaskit.ts';
import { DISPLAY_SHADERS, displayShader } from '../src/displayShader.ts';
import { referenceDisplayShader } from './helpers/referenceFalloff.ts';
const require = createRequire(import.meta.url),
  ck = await require('canvaskit-wasm')({
    wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
  });
test('all eight display variants are byte-identical to the reference calculation for plain, directional, patterned and opening lights', () => {
  const w = 16,
    h = 24,
    info = {
      width: w,
      height: h,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    };
  const pixels = Uint8Array.from(
    Array.from({ length: w * h }, (_, i) => [
      30 + (i % 170),
      40 + (i % 120),
      60 + (i % 100),
      i % 7 ? 255 : 128,
    ]).flat(),
  );
  const image = ck.MakeImage(info, pixels, w * 4),
    mask = ck.MakeImage(
      info,
      pixels.map((v, i) => (i % 4 === 3 ? 255 : v)),
      w * 4,
    ),
    selected = new Uint8Array(w * h);
  selected.fill(255, w + 5, w + 10);
  selected.fill(255, 2 * w + 5, 2 * w + 10);
  const asset = {
    sourceSize: { width: w, height: h },
    pivot: { x: 0, y: 0 },
    frames: [
      {
        image: 'bg',
        rect: { x: 0, y: 0, width: w, height: h },
        trim: { x: 0, y: 0 },
        durationMs: 100,
        anchors: { lamp: { x: 7, y: 8 } },
      },
    ],
  };
  const images = { bg: image, paint: mask },
    make = ck.RuntimeEffect.Make.bind(ck.RuntimeEffect);
  try {
    for (const variant of Object.keys(DISPLAY_SHADERS).filter((name) => !name.startsWith('sky-'))) {
      const base = variant.replace('-unshadowed', ''),
        shadows = !variant.endsWith('-unshadowed');
      for (const effect of [
        undefined,
        { shape: 'point', aspect: 0.5, angle: 30 },
        { shape: 'beam', spread: 80, angle: 45 },
        { shape: 'foliage', angle: 40 },
        { shape: 'water', angle: 70, aspect: 1.5 },
        { shape: 'caustics' },
      ] as (LightEffect | undefined)[]) {
        const scene: Scene = {
          heavenloom: 1,
          id: 'pixel-equivalence',
          size: { width: w, height: h },
          hour: 8,
          ambient: { day: { color: '#d0e0ff', intensity: 0.6 }, night: { color: '#aaccee', intensity: 0.4 } },
          assets: { bg: asset },
          instances: [
            { id: 'bg', asset: 'bg', x: 0, y: 0, castShadow: false },
            { id: 'actor', asset: 'bg', x: 4, y: 8, scale: 1 },
          ],
          lights: [
            {
              id: 'lamp',
              instance: 'bg',
              anchor: 'lamp',
              color: '#ffc080',
              intensity: 1.7,
              radius: 20,
              softness: 0.4,
              effect,
              shadows,
              side: 'back',
            },
            {
              id: 'sun',
              type: 'directional',
              angle: 245,
              elevation: 25,
              color: '#ffe0a0',
              intensity: 0.5,
              softness: 0.3,
            },
          ],
          post: { halo: 1, rim: 0.5, vignette: 0.2 },
        };
        if (base !== 'legacy') {
          scene.lightMask = { image: 'paint', reach: true };
          scene.post = { ...scene.post, shadowTint: '#d0e0ff', highlightTint: '#ffeedd', saturation: 1.1 };
        }
        if (base === 'art' || base === 'bounce')
          for (const kind of ['roof', 'window'] as const)
            scene.lights.push({
              id: kind,
              type: 'opening',
              angle: 245,
              elevation: 8,
              color: '#ffd090',
              intensity: 2,
              softness: 0.3,
              opening: {
                kind,
                ...(kind === 'window' ? { wall: 'left' as const } : {}),
                followSky: false,
                skyTint: false,
                shape: selectionFromPixels(w, h, selected),
                planes: [{ y: 21, depth: 0.3, wallY: 19 }],
                haze: 1.4,
                bounce: base === 'bounce' ? 0.3 : 0,
                dust: { count: 10, speed: 1 },
              },
            });
        const frame = resolveFrame(scene, 333);
        assert.equal(displayShader(frame, scene.post), variant);
        const render = (reference: boolean) => {
          ck.RuntimeEffect.Make = (code: string, onError: any) =>
            make(
              reference && Object.values(DISPLAY_SHADERS).includes(code)
                ? referenceDisplayShader(code)
                : code,
              onError,
            );
          const output = renderCanvasKitFrame(ck, frame, images, { post: scene.post, displayScale: 2 });
          try {
            return output.readPixels(0, 0, { ...info, width: w * 2, height: h * 2 });
          } finally {
            output.delete();
          }
        };
        assert.deepEqual(render(false), render(true), variant + ' / ' + (effect?.shape ?? 'round point'));
      }
    }
  } finally {
    ck.RuntimeEffect.Make = make;
    image.delete();
    mask.delete();
  }
});
