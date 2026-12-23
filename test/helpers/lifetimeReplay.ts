import assert from 'node:assert/strict';
import { resolveFrame, selectionFromPixels, type Scene } from '../../src/index.ts';
import {
  lightingUniforms,
  packLightingUniforms,
  sceneBufferKey,
  shadowBufferKey,
  selectShadowPassLights,
} from '../../src/lighting.ts';
import { openingShapeKey, openingGeometryKey } from '../../src/openings.ts';
import { packArtUniforms } from '../../src/artLighting.ts';
import { createSkiaFrameRenderer, type FrameRequest } from '../../src/skiaFrameRenderer.ts';
import { displayShader } from '../../src/displayShader.ts';
import { trackedSkia } from './trackedSkia.ts';
import { createPictureSlot } from '../../src/frameCache.ts';

export function lifetimeReplay(ck: any, frames = 2000) {
  const tracking = trackedSkia(ck),
    skia = tracking.api,
    w = 16,
    h = 24;
  const pixels = new Uint8Array(w * h * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([70, 100, 140, 255], i);
  const data = skia.Data.fromBytes(pixels);
  let image: any;
  try {
    image = skia.Image.MakeImage({ width: w, height: h, colorType: 4, alphaType: 2 }, data, w * 4);
  } finally {
    data.dispose();
  }
  const selected = new Uint8Array(w * h);
  for (let y = 1; y < 4; y++) for (let x = 5; x < 10; x++) selected[y * w + x] = 255;
  const scene: Scene = {
    heavenloom: 1,
    id: 'lifetime-replay',
    size: { width: w, height: h },
    hour: 8,
    ambient: { day: { color: '#ffffff', intensity: 0.7 }, night: { color: '#ffffff', intensity: 0.4 } },
    assets: {
      bg: {
        sourceSize: { width: w, height: h },
        pivot: { x: 0, y: 0 },
        frames: [
          {
            image: 'bg',
            rect: { x: 0, y: 0, width: w, height: h },
            trim: { x: 0, y: 0 },
            durationMs: 100,
            anchors: { lamp: { x: 3, y: 5 } },
          },
        ],
      },
      actor: {
        sourceSize: { width: 4, height: 6 },
        pivot: { x: 2, y: 6 },
        frames: [0, 1].map((i) => ({
          image: 'bg',
          rect: { x: i * 4, y: 0, width: 4, height: 6 },
          trim: { x: 0, y: 0 },
          durationMs: 100,
        })),
      },
    },
    instances: [
      { id: 'bg', asset: 'bg', x: 0, y: 0, castShadow: false },
      { id: 'actor', asset: 'actor', x: 8, y: 20, castShadow: true },
    ],
    lights: [
      {
        id: 'lamp',
        instance: 'bg',
        anchor: 'lamp',
        intensity: 0.8,
        color: '#ffbb88',
        radius: 15,
        softness: 0.3,
        flicker: 0.2,
        shadows: true,
        side: 'back',
      },
      {
        id: 'sun',
        type: 'directional',
        cycle: 'sun',
        intensity: 1,
        color: '#ffe0a0',
        softness: 0.3,
        affects: [],
      },
      {
        id: 'moon',
        type: 'directional',
        cycle: 'moon',
        intensity: 0.2,
        color: '#aac8ff',
        softness: 0.3,
        affects: [],
      },
      {
        id: 'roof',
        type: 'opening',
        angle: 250,
        elevation: 25,
        intensity: 2,
        color: '#ffffff',
        softness: 0.3,
        opening: {
          followSky: false,
          shape: selectionFromPixels(w, h, selected),
          planes: [{ y: 21, depth: 0.3, wallY: 19 }],
          haze: 0.8,
        },
      },
      {
        id: 'window',
        type: 'opening',
        angle: 250,
        elevation: 25,
        intensity: 1,
        color: '#ffffff',
        softness: 0.3,
        opening: {
          kind: 'window',
          wall: 'left',
          followSky: false,
          shape: selectionFromPixels(w, h, selected),
          planes: [{ y: 21 }],
          haze: 1.4,
        },
      },
    ],
  };
  const renderer = createSkiaFrameRenderer(skia, false),
    display = skia.Surface.Make(w, h),
    images = { bg: image },
    slot = createPictureSlot<any>();
  const runs: any[] = [];
  const median = (values: number[]) => {
    const sorted = values.toSorted((a, b) => a - b);
    return +(
      sorted.length % 2
        ? sorted[sorted.length >> 1]
        : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
    ).toFixed(4);
  };
  try {
    for (const mode of ['fixed-direction', 'sky-direction', 'features-off'] as const) {
      scene.lights = mode === 'features-off' ? scene.lights.filter((l) => !l.opening) : scene.lights;
      for (const light of scene.lights)
        if (light.opening) {
          light.opening.followSky = mode === 'fixed-direction' ? false : true;
          if (mode === 'sky-direction') delete light.angle;
        }
      let previousKey: string | undefined,
        baseline: Record<string, number> | undefined,
        refreshes = 0,
        uploads = 0,
        expectedRefreshes = 0,
        sceneRefreshes = 0,
        shadowRefreshes = 0;
      const times: number[] = [];
      for (let i = 0; i < frames; i++) {
        // Fixed sources: hour changes every frame but geometry must stay cached.
        // Sky sources: hold each direction for ten dust/animation frames.
        scene.hour = mode === 'fixed-direction' ? (i * 0.013) % 24 : (Math.floor(i / 10) * 0.13) % 24;
        const start = performance.now(),
          frame = resolveFrame(scene, i * 17),
          variant = displayShader(frame),
          art = !variant.startsWith('legacy');
        const key = art ? openingGeometryKey(frame) : undefined;
        const request: FrameRequest = {
          frame,
          images,
          textureVersion: 1,
          sceneKey: sceneBufferKey(frame),
          shadowKey: shadowBufferKey(frame),
          hasShadows: selectShadowPassLights(frame).length > 0,
          width: w,
          height: h,
          scale: 1,
          uniforms: packLightingUniforms(lightingUniforms(frame)),
          variant,
          ...(art
            ? { artKey: openingShapeKey(frame), openingKey: key, artUniforms: packArtUniforms(frame) }
            : {}),
        };
        const picture = renderer.render(request);
        slot.publish(picture, (next) => {
          display.getCanvas().clear(skia.Color('transparent'));
          display.getCanvas().drawPicture(next);
          display.flush();
        });
        const metrics = renderer.metrics();
        refreshes += +metrics.openingRefreshed;
        uploads += +metrics.shapeUploaded;
        sceneRefreshes += +metrics.sceneRefreshed;
        shadowRefreshes += +metrics.shadowRefreshed;
        const expected = art && (i === 0 || key !== previousKey);
        expectedRefreshes += +expected;
        assert.equal(
          metrics.openingRefreshed,
          expected,
          'unexpected projection refresh at ' + mode + ' frame ' + i,
        );
        previousKey = key;
        const live = tracking.live();
        baseline ??= live;
        assert.deepEqual(live, baseline, 'live native handles grew at ' + mode + ' frame ' + i);
        times.push(performance.now() - start);
      }
      runs.push({
        mode,
        frames,
        refreshes,
        expectedRefreshes,
        sceneRefreshes,
        shadowRefreshes,
        shapeUploads: uploads,
        live: baseline,
        medianMs: median(times),
        quartersMs: [0, 1, 2, 3].map((q) => median(times.slice((q * frames) / 4, ((q + 1) * frames) / 4))),
      });
    }
  } finally {
    slot.dispose();
    renderer.dispose();
    display.dispose();
    image.dispose();
  }
  return { runs, counts: tracking.counts(), remaining: tracking.live() };
}
