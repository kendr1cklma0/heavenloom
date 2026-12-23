import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import {
  resolveFrame,
  validateScene,
  stringifyScene,
  parseScene,
  selectionFromPixels,
  type Scene,
} from '../src/index.ts';
import { renderCanvasKitFrame } from '../src/canvaskit.ts';
import {
  OPENING_SKSL,
  openingAtlas,
  openingPassLayout,
  openingGeometryKey,
  openingFootprints,
} from '../src/openings.ts';
import { ART_LIGHTING_SKSL } from '../src/artLighting.ts';
const require = createRequire(import.meta.url);
const ck = await require('canvaskit-wasm')({
  wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
});
const info = (width: number, height: number) => ({
  width,
  height,
  colorType: ck.ColorType.RGBA_8888,
  alphaType: ck.AlphaType.Premul,
  colorSpace: ck.ColorSpace.SRGB,
});
function image(width: number, height: number, r: number, g = r, b = r) {
  return ck.MakeImage(
    info(width, height),
    Uint8Array.from(Array.from({ length: width * height }, () => [r, g, b, 255]).flat()),
    width * 4,
  );
}
function fixture(): Scene {
  const selected = new Uint8Array(32 * 40);
  for (let y = 2; y < 6; y++) for (const x of [12, 13, 16, 17]) selected[y * 32 + x] = 255;
  return {
    heavenloom: 1,
    id: 'art',
    size: { width: 32, height: 40 },
    hour: 12,
    ambient: { day: { color: '#ffffff', intensity: 0.2 }, night: { color: '#9bbcff', intensity: 0.1 } },
    assets: {
      bg: {
        sourceSize: { width: 32, height: 40 },
        pivot: { x: 0, y: 0 },
        frames: [
          {
            image: 'bg',
            rect: { x: 0, y: 0, width: 32, height: 40 },
            trim: { x: 0, y: 0 },
            durationMs: 1000,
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
        color: '#ffe0a0',
        intensity: 1,
        softness: 0,
        cycle: 'sun',
        affects: [],
      },
      {
        id: 'moon',
        type: 'directional',
        angle: 270,
        elevation: 45,
        color: '#9bbcff',
        intensity: 0.3,
        softness: 0,
        cycle: 'moon',
        affects: [],
      },
      {
        id: 'opening',
        type: 'opening',
        color: '#ffffff',
        intensity: 2,
        softness: 0,
        opening: {
          shape: selectionFromPixels(32, 40, selected),
          planes: [{ y: 30, depth: 1 }],
          haze: 0.5,
          dust: { count: 0, speed: 1 },
        },
      },
    ],
    post: { halo: 1, rim: 0 },
  };
}
function render(scene: Scene, ms = 0, mask?: Uint8Array, base = 130) {
  const bg = image(32, 40, base),
    paint = mask ? ck.MakeImage(info(32, 40), mask, 32 * 4) : undefined;
  const output = renderCanvasKitFrame(
    ck,
    resolveFrame(scene, ms),
    { bg, ...(paint ? { paint } : {}) },
    { post: scene.post },
  );
  try {
    return output.readPixels(0, 0, info(32, 40)) as Uint8Array;
  } finally {
    output.delete();
    bg.delete();
    paint?.delete();
  }
}
test('art shaders compile and no-mask neutral grade is byte-identical', () => {
  const errors: string[] = [];
  for (const code of [ART_LIGHTING_SKSL, OPENING_SKSL]) {
    const effect = ck.RuntimeEffect.Make(code, (error: string) => errors.push(error));
    assert.ok(effect, errors.join('\n'));
    effect.delete();
  }
  const s = fixture();
  s.lights = [];
  const before = render(s);
  s.post = { ...s.post, shadowTint: '#ffffff', highlightTint: '#ffffff', contrast: 1, saturation: 1 };
  assert.deepEqual(render(s), before);
});
test('projected patches preserve opening bars and move with the sky direction', () => {
  const s = fixture(),
    frame = resolveFrame(s, 0),
    atlas = openingAtlas(frame),
    source = ck.MakeImage(info(atlas.width, atlas.height), atlas.pixels, atlas.width * 4),
    surface = ck.MakeSurface(32, 40),
    effect = ck.RuntimeEffect.Make(OPENING_SKSL);
  const child = source.makeShaderOptions(
    ck.TileMode.Decal,
    ck.TileMode.Decal,
    ck.FilterMode.Nearest,
    ck.MipmapMode.None,
  );
  try {
    const item = openingPassLayout(frame)[0],
      shader = effect.makeShaderWithChildren(item.uniforms, [child]),
      paint = new ck.Paint();
    paint.setShader(shader);
    surface.getCanvas().drawRect(ck.XYWHRect(...item.rect), paint);
    surface.flush();
    const output = surface.makeImageSnapshot();
    try {
      const pixels = output.readPixels(0, 0, info(32, 40));
      assert.ok(pixels[(31 * 32 + 12) * 4] > 200);
      assert.equal(pixels[(31 * 32 + 15) * 4], 0, 'bar remains a dark gap');
    } finally {
      output.delete();
      shader.delete();
      paint.delete();
    }
    const center = (hour: number) => {
      surface.getCanvas().clear(ck.TRANSPARENT);
      const next = openingPassLayout(resolveFrame(s, 0, { hour }))[0],
        shader = effect.makeShaderWithChildren(next.uniforms, [child]),
        paint = new ck.Paint();
      try {
        paint.setShader(shader);
        surface.getCanvas().drawRect(ck.XYWHRect(...next.rect), paint);
        surface.flush();
        const output = surface.makeImageSnapshot();
        try {
          const bytes = output.readPixels(0, 0, info(32, 40));
          let weight = 0,
            sum = 0;
          for (let y = 30; y < 35; y++)
            for (let x = 0; x < 32; x++) {
              const value = bytes[(y * 32 + x) * 4];
              weight += value;
              sum += value * x;
            }
          assert.ok(weight > 0);
          return sum / weight;
        } finally {
          output.delete();
        }
      } finally {
        shader.delete();
        paint.delete();
      }
    };
    assert.ok(center(9) > center(15) + 10, 'real projected patch moves from right to left');
    assert.notEqual(
      openingGeometryKey(resolveFrame(s, 0, { hour: 9 })),
      openingGeometryKey(resolveFrame(s, 0, { hour: 15 })),
    );
  } finally {
    child.delete();
    source.delete();
    effect.delete();
    surface.dispose();
  }
});
test('opening follows sun, moon, and is off with neither sky source enabled; schema round-trips', () => {
  const s = fixture(),
    at = (hour: number) => resolveFrame(s, 0, { hour }).lights.find((l) => l.id === 'opening')!;
  assert.equal(at(12).color, '#ffe0a0');
  assert.ok(at(12).intensity > at(0).intensity);
  assert.equal(at(0).color, '#9bbcff');
  assert.ok(at(18).intensity > 0, 'twilight overlaps the opening handoff');
  assert.ok(
    parseInt(at(18).color.slice(1, 3), 16) > parseInt(at(18).color.slice(5), 16),
    'dusk retains warm sunlight',
  );
  s.lights[0].enabled = false;
  s.lights[1].enabled = false;
  assert.equal(at(12).intensity, 0);
  assert.equal(at(0).intensity, 0);
  s.lights[2].opening!.followSky = false;
  s.lights[2].angle = 250;
  s.lights[2].time = 'day';
  assert.equal(at(12).angle, 250);
  assert.equal(at(12).intensity, 2);
  assert.equal(at(0).intensity, 0);
  assert.deepEqual(parseScene(stringifyScene(s)), s);
  for (const change of [
    (v: Scene) => v.lights[2].opening!.shape.runs.push(9999, 1),
    (v: Scene) => v.lights[2].opening!.planes.push({ y: 10 }, { y: 20 }),
    (v: Scene) => {
      v.post!.contrast = -1;
    },
  ]) {
    const invalid = structuredClone(s);
    change(invalid);
    assert.throws(() => validateScene(invalid));
  }
});

test('low moon shafts follow roof and window openings without adding global interior haze', () => {
  const s = fixture(),
    moon = s.lights[1];
  moon.elevation = 28;
  moon.shafts = 0.5;
  s.hour = 22;
  s.post!.halo = 0;
  for (const kind of ['roof', 'window'] as const) {
    s.lights[2].opening!.kind = kind;
    if (kind === 'window') s.lights[2].opening!.wall = 'left';
    const frame = resolveFrame(s, 0),
      source = frame.lights.find((l) => l.id === 'moon')!,
      opening = frame.lights.find((l) => l.id === 'opening')!;
    assert.equal(opening.angle, source.angle);
    assert.equal(opening.elevation, source.elevation);
    assert.equal(opening.color, moon.color);
    const withShafts = render(s);
    moon.shafts = 0;
    assert.deepEqual(render(s), withShafts, 'sky reference does not leak outside apertures');
    moon.shafts = 0.5;
    s.lights[2].enabled = false;
    const closed = render(s);
    s.lights[2].enabled = true;
    assert.ok(
      withShafts.some((value, i) => i % 4 !== 3 && value > closed[i] + 2),
      kind + ': opening transports moonlight',
    );
  }
});
test('painted darkness only darkens and opted-out lights retain their contribution', () => {
  const s = fixture();
  s.lights = [];
  const before = render(s),
    mask = new Uint8Array(32 * 40 * 4);
  for (let i = 0; i < mask.length; i += 4) {
    mask[i] = 200;
    mask[i + 3] = 255;
  }
  s.lightMask = { image: 'paint' };
  const after = render(s, 0, mask);
  for (let i = 0; i < after.length; i += 4) assert.ok(after[i] <= before[i]);
  assert.ok(after[0] < before[0] / 2);
  s.ambient.day.intensity = 0;
  s.ambient.night.intensity = 0;
  s.lights = [
    {
      id: 'fill',
      type: 'directional',
      angle: 270,
      elevation: 45,
      color: '#ffffff',
      intensity: 0.7,
      softness: 0,
    },
  ];
  delete s.lightMask;
  const lit = render(s);
  s.lightMask = { image: 'paint' };
  assert.deepEqual(render(s, 0, mask), lit, 'light opts out of darkness by default');
  s.lights[0].obeyDarkness = true;
  assert.ok(render(s, 0, mask)[0] < lit[0] / 2);
});
test('animated one-pixel dust never appears outside cached shaft coverage', () => {
  const s = fixture();
  s.lights[2].opening!.dust = { count: 1000, speed: 2 };
  const a = render(s, 0),
    b = render(s, 6000);
  let changes = 0;
  for (let y = 8; y < 28; y++)
    for (let x = 0; x < 32; x++) {
      const offset = (y * 32 + x) * 4;
      if (x < 12 || x > 17) assert.deepEqual(a.subarray(offset, offset + 4), b.subarray(offset, offset + 4));
      else if (a[offset] !== b[offset]) changes++;
    }
  assert.ok(changes > 0, 'dust moves inside the shafts');
});
test('casters in shafts receive body/rim illumination, respecting affects', () => {
  const s = fixture();
  s.assets.hero = {
    sourceSize: { width: 6, height: 20 },
    pivot: { x: 0, y: 0 },
    frames: [
      { image: 'bg', rect: { x: 0, y: 0, width: 6, height: 20 }, trim: { x: 0, y: 0 }, durationMs: 1000 },
    ],
  };
  s.instances.push({ id: 'hero', asset: 'hero', x: 12, y: 12, castShadow: true });
  s.post!.rim = 0.5;
  s.lights[2].intensity = 1;
  const all = render(s),
    edge = (12 * 32 + 13) * 4,
    interior = (22 * 32 + 13) * 4;
  assert.ok(all[edge] > all[interior] + 10, 'caster edge faces the aperture source');
  s.lights[2].affects = ['bg'];
  const excluded = render(s);
  assert.ok(all[interior] > excluded[interior] + 10, 'shaft illuminates receiving sprite body');
});
test('painted sun reach restricts sky lights without altering ordinary lamp contribution', () => {
  const s = fixture();
  s.ambient.day.intensity = 0;
  s.ambient.night.intensity = 0;
  s.lights = [
    {
      id: 'sky',
      type: 'directional',
      angle: 270,
      elevation: 45,
      color: '#ffffff',
      intensity: 0.7,
      softness: 0,
    },
  ];
  const original = render(s),
    mask = new Uint8Array(32 * 40 * 4);
  for (let i = 3; i < mask.length; i += 4) mask[i] = 255;
  s.lightMask = { image: 'paint', reach: true };
  assert.equal(render(s, 0, mask)[0], 0);
  s.lightMask.reach = false;
  assert.deepEqual(render(s, 0, mask), original);
});
test('full painted darkness retains the default ambient floor and validates its scene control', () => {
  const s = fixture();
  s.lights = [];
  s.ambient.day.intensity = 1;
  s.lightMask = { image: 'paint' };
  const mask = new Uint8Array(32 * 40 * 4);
  for (let i = 0; i < mask.length; i += 4) {
    mask[i] = 255;
    mask[i + 3] = 255;
  }
  const retained = render(s, 0, mask)[0];
  assert.ok(retained >= 31 && retained <= 34, '25% ambient survives');
  s.post!.darknessFloor = 0.5;
  assert.ok(render(s, 0, mask)[0] >= 64);
  for (const value of [0, 1.1, NaN]) {
    s.post!.darknessFloor = value;
    assert.throws(() => validateScene(s), /darknessFloor/);
  }
});
test('darkness polygons and curved strokes cannot clip or bend haze', () => {
  const s = fixture();
  s.ambient.day.intensity = 0;
  s.ambient.night.intensity = 0;
  s.lights[2].obeyDarkness = true;
  s.lights[2].opening!.dust = { count: 0, speed: 0 };
  const plain = render(s, 0, undefined, 0),
    mask = new Uint8Array(32 * 40 * 4);
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 32; x++) {
      const i = (y * 32 + x) * 4;
      mask[i] = x > 14 + 5 * Math.sin(y / 5) ? 255 : 0;
      mask[i + 3] = 255;
    }
  s.lightMask = { image: 'paint' };
  assert.deepEqual(render(s, 0, mask, 0), plain, 'air remains identical across hard and curved mask edges');
});
test('projected shaft cross sections remain straight after the aperture at an oblique angle', () => {
  const s = fixture();
  s.lights[2].opening!.followSky = false;
  s.lights[2].angle = 270 - (Math.atan(0.25 / 0.82) * 180) / Math.PI;
  const frame = resolveFrame(s, 0),
    atlas = openingAtlas(frame),
    source = ck.MakeImage(info(atlas.width, atlas.height), atlas.pixels, atlas.width * 4),
    surface = ck.MakeSurface(32, 40),
    effect = ck.RuntimeEffect.Make(OPENING_SKSL);
  const child = source.makeShaderOptions(
      ck.TileMode.Decal,
      ck.TileMode.Decal,
      ck.FilterMode.Nearest,
      ck.MipmapMode.None,
    ),
    shader = effect.makeShaderWithChildren(openingPassLayout(frame)[0].uniforms, [child]),
    paint = new ck.Paint();
  try {
    paint.setShader(shader);
    surface.getCanvas().drawRect(ck.XYWHRect(0, 0, 32, 40), paint);
    surface.flush();
    const output = surface.makeImageSnapshot();
    try {
      const bytes = output.readPixels(0, 0, info(32, 40));
      let lit = 0;
      for (let x = 2; x < 23; x++) {
        const a = bytes[(8 * 32 + x) * 4 + 1];
        lit += a;
        for (const rows of [4, 8, 12, 16])
          assert.ok(
            Math.abs(a - bytes[((8 + rows) * 32 + x + rows / 4) * 4 + 1]) <= 1,
            'shaft bends at ' + x + ',' + rows,
          );
      }
      assert.ok(lit > 0);
    } finally {
      output.delete();
    }
  } finally {
    paint.delete();
    shader.delete();
    child.delete();
    source.delete();
    surface.dispose();
    effect.delete();
  }
});

test('bounce defaults off byte-for-byte, follows its patch, and obeys receiver targeting', () => {
  const s = fixture(),
    before = render(s);
  s.lights[2].opening!.bounce = 0;
  assert.deepEqual(render(s), before, 'explicit zero is identical to omitted bounce');
  s.lights[2].opening!.bounce = 1;
  s.lights[2].intensity = 8;
  const noBounce = structuredClone(s);
  noBounce.lights[2].opening!.bounce = 0;
  const indirect = render(s),
    direct = render(noBounce),
    outside = (20 * 32 + 5) * 4;
  assert.ok(indirect[outside] > direct[outside], 'surface outside shaft/patch receives broad indirect fill');
  const at = (hour: number) =>
    openingFootprints(resolveFrame(s, 0, { hour }).lights.find((l) => l.opening)!)[0];
  assert.ok(at(9).x > at(15).x + 10, 'fill centroid moves with the projected patch');
  const fixed = resolveFrame(s, 0).lights.find((light) => light.opening)!;
  assert.equal(
    openingFootprints(fixed),
    openingFootprints({ ...fixed, intensity: 2 }),
    'cached dust/intensity frames reuse footprint statistics and projection',
  );
  assert.ok(at(12).area > 0);
  s.lights[2].opening!.planes[0].y = 39;
  assert.ok(at(12).area < 16, 'offscreen footprint loses indirect energy');
  s.lights[2].affects = [];
  assert.deepEqual(
    render(s),
    render({ ...s, lights: s.lights.slice(0, 2) }),
    'excluded receivers get neither direct nor bounce',
  );
  s.lights[2].affects = undefined;
  s.lights[0].enabled = false;
  s.lights[1].enabled = false;
  const disabled = structuredClone(s);
  disabled.lights[2].opening!.bounce = 0;
  assert.deepEqual(
    render(s),
    render(disabled),
    'bounce vanishes when both sky sources are off (sky tint remains independently visible)',
  );
  for (const value of [-0.1, 1.1, NaN]) {
    s.lights[2].opening!.bounce = value;
    assert.throws(() => validateScene(s), /bounce/);
  }
});

test('a reach-blocked landing cannot emit bounce, and far-wall haze lift is opt in', () => {
  const s = fixture();
  s.lightMask = { image: 'paint', reach: true };
  s.lights[2].opening!.bounce = 1;
  s.lights[2].opening!.haze = 0;
  s.lights[2].opening!.skyTint = false;
  const mask = new Uint8Array(32 * 40 * 4);
  for (let i = 3; i < mask.length; i += 4) mask[i] = 255;
  const blocked = render(s, 0, mask);
  s.lights[2].opening!.bounce = 0;
  assert.deepEqual(render(s, 0, mask), blocked);
  delete s.lightMask;
  s.lights[2].opening!.haze = 1;
  const flat = render(s);
  s.lights[2].opening!.hazeDepth = 0;
  assert.deepEqual(render(s), flat);
  s.lights[2].opening!.hazeDepth = 0.5;
  const depth = render(s);
  assert.ok(depth[(10 * 32 + 13) * 4] > flat[(10 * 32 + 13) * 4]);
  assert.equal(depth[(35 * 32 + 13) * 4], flat[(35 * 32 + 13) * 4], 'foreground gains no distant-wall lift');
});
