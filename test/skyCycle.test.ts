import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveFrame, type Scene } from '../src/index.ts';
import { skyPalette, skyWeights, skyAmbient, skyCycle, artDirectionalAt } from '../src/skyCycle.ts';
const scene: Scene = {
  heavenloom: 1,
  id: 'sky',
  size: { width: 32, height: 40 },
  hour: 12,
  ambient: { day: { color: '#ffffff', intensity: 0.2 }, night: { color: '#ffffff', intensity: 0.1 } },
  assets: {},
  instances: [],
  lights: [
    {
      id: 'sun',
      type: 'directional',
      angle: 270,
      elevation: 45,
      color: '#ffe0a0',
      intensity: 1.15,
      softness: 0,
      cycle: 'sun',
    },
    {
      id: 'moon',
      type: 'directional',
      angle: 270,
      elevation: 45,
      color: '#a1bfff',
      intensity: 0.26,
      softness: 0,
      cycle: 'moon',
    },
    {
      id: 'opening',
      type: 'opening',
      color: '#ffffff',
      intensity: 2.4,
      softness: 0,
      opening: { shape: { width: 32, height: 40, runs: [12, 3] }, planes: [{ y: 30 }] },
    },
  ],
};
const energy = (color: string, intensity: number) =>
  [1, 3, 5].map((i) => (parseInt(color.slice(i, i + 2), 16) / 255) * intensity);
test('painted sky weights sum to one, use at most two skies and match ambient transitions', () => {
  let previous = skyWeights(-0.01);
  for (let step = 0; step <= 2400; step++) {
    const hour = step / 100,
      weights = skyWeights(hour),
      values = Object.values(weights);
    assert.ok(Math.abs(values.reduce((a, b) => a + b, 0) - 1) < 1e-12);
    assert.ok(values.every((value) => value >= 0 && value <= 1));
    assert.ok(values.filter((value) => value > 0).length <= 2);
    for (const key of ['day', 'dusk', 'night'] as const) {
      assert.ok(Math.abs(weights[key] - previous[key]) < 0.011, `pop at ${hour}`);
      const palette = {
        day: { color: '#ffffff', intensity: key === 'day' ? 1 : 0 },
        dusk: { color: '#ffffff', intensity: key === 'dusk' ? 1 : 0 },
        night: { color: '#ffffff', intensity: key === 'night' ? 1 : 0 },
      };
      assert.equal(skyAmbient(palette, hour).intensity, weights[key]);
    }
    for (const key of ['day', 'dusk', 'night'] as const)
      assert.ok(Math.abs(skyWeights(hour - 24)[key] - weights[key]) < 1e-12);
    previous = weights;
  }
  assert.deepEqual(skyWeights(12), { day: 1, dusk: 0, night: 0 });
  assert.deepEqual(skyWeights(0), { day: 0, dusk: 0, night: 1 });
  for (const hour of [6, 18]) assert.equal(skyWeights(hour).dusk, 1);
  for (const hour of [5.5, 6.5, 17.5, 18.5]) assert.ok(skyWeights(hour).dusk > 0.7);
});

test('scheduled layers skip zero weights and opt into the shared sun/moon cycle', () => {
  const scheduled = structuredClone(scene);
  scheduled.lights.pop();
  scheduled.assets.sky = {
    sourceSize: scene.size,
    pivot: { x: 0, y: 0 },
    frames: [{ image: 'sky', rect: { x: 0, y: 0, ...scene.size }, trim: { x: 0, y: 0 }, durationMs: 1000 }],
  };
  scheduled.instances = (['day', 'dusk', 'night'] as const).map((time) => ({
    id: time,
    asset: 'sky',
    time,
    lit: false,
    x: 0,
    y: 0,
  }));
  for (const hour of [0, 4.5, 5.25, 6, 6.75, 7.5, 12, 17.25, 18, 18.75, 19.5, 24]) {
    const frame = resolveFrame(scheduled, 0, { hour }),
      weights = skyWeights(hour);
    assert.equal(frame.draws.length, Object.values(weights).filter((value) => value > 0).length);
    for (const draw of frame.draws) assert.equal(draw.opacity, weights[draw.time as keyof typeof weights]);
    const sun = artDirectionalAt(scheduled.lights[0], hour);
    assert.equal(frame.lights[0].intensity, sun.intensity);
    assert.equal(
      frame.lights[1].intensity,
      scheduled.lights[1].intensity * (skyCycle(hour).moon + skyCycle(hour).twilight),
    );
  }
});
test('quarter-hour sky sweep is finite, continuous, warm at dawn/dusk and never loses all sources', () => {
  let previous: ReturnType<typeof resolveFrame> | undefined;
  for (let step = 0; step <= 96; step++) {
    const hour = step / 4,
      frame = resolveFrame(scene, 0, { hour }),
      sun = frame.lights[0],
      moon = frame.lights[1],
      opening = frame.lights[2];
    assert.ok(sun.intensity + moon.intensity > 0, 'source gap at ' + hour);
    assert.ok(opening.intensity > 0, 'opening gap at ' + hour);
    for (let i = 0; i < frame.lights.length; i++) {
      const light = frame.lights[i];
      assert.ok([light.intensity, light.angle!, light.elevation!].every(Number.isFinite));
      assert.match(light.color, /^#[0-9a-f]{6}$/i);
      if (previous) {
        const old = previous.lights[i],
          nowEnergy = energy(light.color, light.intensity),
          oldEnergy = energy(old.color, old.intensity),
          peak = scene.lights[i].intensity * (i === 2 ? 1.15 : 1);
        assert.ok(
          Math.max(...nowEnergy.map((value, c) => Math.abs(value - oldEnergy[c]))) < peak * 0.4,
          'radiance discontinuity ' + light.id + ' at ' + hour,
        );
        assert.ok(Math.abs(light.angle! - old.angle!) < 18, 'direction jump ' + light.id + ' at ' + hour);
      }
    }
    const palette = skyPalette(hour);
    assert.ok(palette.color.every(Number.isFinite));
    if (hour === 6.5 || hour === 17.5) {
      const [r, g, b] = energy(opening.color, 1);
      assert.ok(r > 0.94 && g > 0.54 && g < 0.7 && b < 0.4);
      assert.ok(palette.color[0] > palette.color[2], 'sky must warm with the sunlight');
    }
    previous = frame;
  }
  const noon = resolveFrame(scene, 0, { hour: 12 }).lights[2],
    late = resolveFrame(scene, 0, { hour: 17.5 }).lights[2];
  const dusk = skyPalette(18);
  assert.ok(
    dusk.color[0] > dusk.color[2] * 1.5,
    'fading orange sky must not mix back toward blue while sun remains orange',
  );
  const luma = (light: typeof noon) =>
    energy(light.color, light.intensity).reduce(
      (sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i],
      0,
    );
  assert.ok(luma(late) >= luma(noon) * 0.6, 'sunset patch retains at least 60% of noon incident luma');
});
