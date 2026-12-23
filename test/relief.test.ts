import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolveFrame, validateScene, reliefLight, type Scene } from '../src/index.ts';
import { renderCanvasKitFrame } from '../src/canvaskit.ts';

const require = createRequire(import.meta.url);
const ck = await require('canvaskit-wasm')({
  wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
});
const W = 48,
  H = 48,
  FLOOR = 24;
const image = (pixel: (x: number, y: number) => number[]) => {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set([...pixel(x, y), 255], (y * W + x) * 4);
  return ck.MakeImage(
    {
      width: W,
      height: H,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    },
    data,
    W * 4,
  );
};
// Open sky over a flat floor, with one painted pillar standing on y = 26.
const pillar = (x: number, y: number) => x >= 22 && x < 26 && y >= 8 && y < 26;
const images = {
  bg: image(() => [128, 128, 128]),
  relief: image((x, y) => [128, 128, pillar(x, y) ? 26 - y : y < FLOOR ? 255 : 0]),
};
const scene = (relief?: Scene['relief']): Scene => ({
  heavenloom: 1,
  id: 'relief',
  size: { width: W, height: H },
  hour: 12,
  ambient: { day: { color: '#ffffff', intensity: 1 }, night: { color: '#ffffff', intensity: 1 } },
  assets: {
    bg: {
      sourceSize: { width: W, height: H },
      pivot: { x: 0, y: 0 },
      frames: [
        { image: 'bg', rect: { x: 0, y: 0, width: W, height: H }, trim: { x: 0, y: 0 }, durationMs: 100 },
      ],
    },
  },
  instances: [{ id: 'bg', asset: 'bg', x: 0, y: 0 }],
  lights: [],
  ...(relief ? { relief } : {}),
});
const render = (value: Scene, hour: number) => {
  const result = renderCanvasKitFrame(ck, resolveFrame(value, 0, { hour }), images);
  const pixels = result.readPixels(0, 0, {
    width: W,
    height: H,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  }) as Uint8Array;
  result.delete();
  return (x: number, y: number) => pixels[(y * W + x) * 4 + 1];
};
const options = { image: 'relief', rays: 0, surface: 0 };

test('a painted pillar throws its shadow away from the sun, and it swings over by evening', () => {
  const row = FLOOR + 4;
  const sum = (at: (x: number, y: number) => number, from: number) => {
    let total = 0;
    for (let y = row - 3; y < row + 4; y++) for (let x = from; x < from + 18; x++) total += at(x, y);
    return total;
  };
  const flat = (hour: number) => render(scene({ ...options, shadow: 0 }), hour);
  const cost = (hour: number, from: number) => sum(flat(hour), from) - sum(render(scene(options), hour), from);
  assert.ok(cost(8, 28) > cost(8, 2) + 100, 'morning sun on the left, shadow on the right');
  assert.ok(cost(16.5, 2) > cost(16.5, 28) + 100, 'evening sun on the right, shadow on the left');
  assert.ok(render(scene(options), 8)(40, 4) === flat(8)(40, 4), 'open sky never receives a shadow');
});

test('shafts of low sun never draw shapes inside a dark doorway, unless they come from a painted gap', () => {
  const door = (x: number, y: number) => x >= 16 && x < 32 && y >= 24 && y < 44;
  const dark = { ...images, bg: image((x, y) => (door(x, y) ? [20, 14, 22] : [160, 120, 90])),
    relief: image((_x, y) => [128, 128, y < 16 ? 255 : 46 - y > 1 ? 46 - y : 0]) };
  const spread = (relief: Scene['relief']) => {
    const frame = resolveFrame(scene(relief), 0, { hour: 17 }),
      result = renderCanvasKitFrame(ck, frame, dark);
    const pixels = result.readPixels(0, 0, {
      width: W, height: H, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB,
    }) as Uint8Array;
    result.delete();
    const inside: number[] = [];
    for (let y = 25; y < 43; y++) for (let x = 17; x < 31; x++) inside.push(pixels[(y * W + x) * 4]);
    return Math.max(...inside) - Math.min(...inside);
  };
  const open = { image: 'relief', rays: 1, surface: 0, shadow: 0 };
  assert.ok(spread(open) <= 4, `doorway varies by ${spread(open)}`);
  assert.ok(spread({ ...open, gap: { x: 30, y: -6 } }) > 8, 'a cave keeps its beam over dark rock');
});

test('sun and moon share one continuous arc and fade out before they change places', () => {
  const at = (hour: number, rise?: 'left' | 'right') => reliefLight({ image: 'relief', rise }, hour);
  assert.ok(at(7).across < -0.5 && Math.abs(at(12).across) < 0.01 && at(17).across > 0.5);
  assert.equal(at(7, 'right').across, -at(7).across);
  assert.ok(Math.abs(at(12).slope) < Math.abs(at(8).slope));
  let previous = at(0);
  for (let minute = 1; minute <= 1440; minute++) {
    const next = at((minute / 60) % 24);
    assert.ok(Math.abs(next.strength - previous.strength) < 0.03, `strength at ${minute / 60}`);
    if (Math.min(next.strength, previous.strength) > 0.01)
      assert.ok(Math.abs(next.across - previous.across) < 0.02, `direction at ${minute / 60}`);
    previous = next;
  }
});

test('omitted relief leaves the frame untouched, and its options are validated', () => {
  assert.equal(resolveFrame(scene(), 0).relief, undefined);
  const plain = render(scene(), 12);
  assert.equal(plain(5, 40), 128);
  const bad = (relief: object) => () => validateScene(scene({ image: 'relief', ...relief } as Scene['relief']));
  assert.throws(bad({ rise: 'top' }), /rise/);
  assert.throws(bad({ shadow: 2 }), /shadow/);
  assert.throws(bad({ gap: { x: 'a', y: 0 } }), /gap/);
  assert.doesNotThrow(bad({ rise: 'right', gap: { x: 3, y: -4 }, haze: 0.2, depth: 20, seed: 4 }));
  const { relief: _relief, ...missing } = images;
  assert.throws(() => renderCanvasKitFrame(ck, resolveFrame(scene(options), 0), missing), /relief/);
});
