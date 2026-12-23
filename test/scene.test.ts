import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ambientAt,
  frameAt,
  parseScene,
  resolveFrame,
  stringifyScene,
  validateScene,
  type Scene,
} from '../src/index.ts';

function fixture(): Scene {
  return {
    heavenloom: 1,
    id: 'anchor-test',
    size: { width: 268, height: 360 },
    hour: 21,
    ambient: { day: { color: '#ffffff', intensity: 1 }, night: { color: '#204080', intensity: 0.25 } },
    assets: {
      lantern: {
        sourceSize: { width: 20, height: 30 },
        pivot: { x: 10, y: 30 },
        frames: [
          {
            image: 'lantern-sheet',
            emissiveImage: 'lantern-mask',
            rect: { x: 0, y: 0, width: 8, height: 12 },
            trim: { x: 2, y: 4 },
            durationMs: 100,
            anchors: { flame: { x: 6.5, y: 8.5, angle: 30, order: 'front' } },
          },
          {
            image: 'lantern-sheet',
            rect: { x: 8, y: 0, width: 10, height: 10 },
            trim: { x: 8, y: 5 },
            durationMs: 200,
            anchors: { flame: { x: 12.5, y: 9.5, enabled: false } },
          },
          {
            image: 'lantern-sheet',
            rect: { x: 18, y: 0, width: 6, height: 11 },
            trim: { x: 5, y: 2 },
            durationMs: 50,
            anchors: { flame: { x: 8.5, y: 6.5 } },
          },
        ],
      },
    },
    instances: [{ id: 'lamp', asset: 'lantern', x: 100, y: 200, scale: 2 }],
    lights: [
      {
        id: 'fire',
        instance: 'lamp',
        anchor: 'flame',
        color: '#ff8844',
        intensity: 1.5,
        radius: 75,
        softness: 0.6,
      },
    ],
  };
}

test('instance time and lit fields validate, round-trip and filter lighting targets', () => {
  const scene = fixture();
  for (const time of ['always', 'day', 'dusk', 'night'] as const) {
    scene.instances[0].time = time;
    scene.instances[0].lit = false;
    const parsed = parseScene(stringifyScene(scene));
    assert.equal(parsed.instances[0].time, time);
    assert.equal(parsed.instances[0].lit, false);
    const frame = resolveFrame(parsed, 0, { hour: time === 'night' ? 0 : time === 'dusk' ? 6 : 12 });
    assert.equal(frame.draws[0].opacity, 1);
    assert.equal(frame.draws[0].castShadow, false);
    assert.deepEqual(frame.lights[0].affects, []);
  }
  for (const [key, values] of [
    ['time', ['', 'sun', 'Day', null, 1, true]],
    ['lit', [null, 0, 'false']],
  ] as const) {
    for (const value of values) {
      const broken = structuredClone(scene);
      Object.assign(broken.instances[0], { [key]: value });
      assert.throws(() => validateScene(broken), new RegExp(`instances\\[0\\]\\.${key}`));
      assert.throws(() => parseScene(JSON.stringify(broken)), new RegExp(`instances\\[0\\]\\.${key}`));
    }
  }
});

test('optional instance and light names validate and round-trip without changing old scenes', () => {
  const scene = fixture();
  assert.doesNotThrow(() => validateScene(scene));
  scene.instances[0].name = '提灯 (left)';
  scene.lights[0].name = '炎';
  const restored = parseScene(stringifyScene(scene));
  assert.equal(restored.instances[0].name, '提灯 (left)');
  assert.equal(restored.lights[0].name, '炎');
  for (const invalid of ['', '   ', 42, null]) {
    const broken = structuredClone(scene) as unknown as {
      instances: { name: unknown }[];
      lights: { name: unknown }[];
    };
    broken.instances[0].name = invalid;
    assert.throws(() => validateScene(broken), /instances\[0\]\.name/);
    broken.instances[0].name = 'Valid';
    broken.lights[0].name = invalid;
    assert.throws(() => validateScene(broken), /lights\[0\]\.name/);
  }
});

test('variable frame durations use half-open intervals, clamp and loop deterministically', () => {
  const asset = fixture().assets.lantern;
  for (const [ms, expected] of [
    [-100, 0],
    [0, 0],
    [99.9, 0],
    [100, 1],
    [299.9, 1],
    [300, 2],
    [349.9, 2],
    [350, 0],
    [450, 1],
  ])
    assert.equal(frameAt(asset, ms), expected, `time ${ms}`);
  assert.equal(frameAt(asset, 350, false), 2);
  assert.equal(frameAt(asset, 35000, false), 2);
  assert.throws(() => frameAt(asset, NaN), /time/);
});

test('trim, bottom pivot, scale and flip use the same source transform for sprite and anchors', () => {
  const scene = fixture();
  const a = resolveFrame(scene, 0),
    draw = a.draws[0];
  assert.deepEqual([draw.x, draw.y, draw.width, draw.height], [84, 148, 16, 24]);
  assert.deepEqual(draw.anchors.flame, { x: 93, y: 157, angle: 30, order: 'front' });
  assert.deepEqual([a.lights[0].x, a.lights[0].y], [93, 157]);
  assert.equal(draw.emissiveImage, 'lantern-mask');
  scene.instances[0].flipX = true;
  const b = resolveFrame(scene, 0),
    mirrored = b.draws[0];
  assert.deepEqual([mirrored.x, mirrored.y, mirrored.width, mirrored.height], [100, 148, 16, 24]);
  assert.deepEqual(mirrored.anchors.flame, { x: 107, y: 157, angle: 150, order: 'front' });
  assert.deepEqual([b.lights[0].x, b.lights[0].y, b.lights[0].radius], [107, 157, 75]);
  // The light stays on the matching source pixel center in the mirrored crop.
  assert.equal(mirrored.anchors.flame.x, mirrored.x + (8 - (6.5 - 2)) * 2);
  assert.equal(mirrored.assetId, 'lantern');
  assert.equal(mirrored.frameIndex, 0);
});

test('a frame without an enabled anchor extinguishes its light instead of reusing another frame', () => {
  const scene = fixture();
  assert.equal(resolveFrame(scene, 100).lights.length, 0);
  assert.equal(resolveFrame(scene, 300).lights.length, 1);
  scene.instances[0].visible = false;
  assert.equal(resolveFrame(scene, 300).draws.length, 0);
  assert.equal(resolveFrame(scene, 300).lights.length, 0);
});

test('light targets, draw order, offset and flicker remain reproducible', () => {
  const scene = fixture();
  scene.instances.push(
    { id: 'background', asset: 'lantern', x: 0, y: 0, z: -1 },
    { id: 'same-z', asset: 'lantern', x: 0, y: 0 },
  );
  scene.lights[0].flicker = 0.4;
  const a = resolveFrame(scene, 0);
  assert.deepEqual(
    a.draws.map((d) => d.instanceId),
    ['background', 'lamp', 'same-z'],
  );
  assert.deepEqual(a.lights[0].affects, ['background', 'lamp', 'same-z']);
  assert.deepEqual(resolveFrame(scene, 0), a);
  scene.lights[0].affects = ['background'];
  assert.deepEqual(resolveFrame(scene, 0).lights[0].affects, ['background']);
  scene.instances[0].offsetMs = 100;
  assert.equal(resolveFrame(scene, 0).lights.length, 0);
});

test('day/night endpoints and hour normalization are shared by every host', () => {
  const scene = fixture();
  assert.deepEqual(ambientAt(scene, 0), scene.ambient.night);
  assert.deepEqual(ambientAt(scene, 12), scene.ambient.day);
  assert.deepEqual(ambientAt(scene, 24), scene.ambient.night);
  assert.equal(resolveFrame(scene, 0, { hour: 25 }).hour, 1);
  assert.deepEqual(resolveFrame(scene, 0, { hour: undefined }), resolveFrame(scene, 0));
});

test('versioned JSON round-trips the scene and rejects invalid references and geometry', () => {
  const original = fixture();
  assert.deepEqual(parseScene(stringifyScene(original)), original);
  assert.throws(() => parseScene('{'), SyntaxError);
  const cases: [string, (scene: Scene) => void, RegExp][] = [
    [
      'version',
      (s) => {
        (s as { heavenloom: number }).heavenloom = 2;
      },
      /version/,
    ],
    ['duplicate', (s) => s.instances.push({ ...s.instances[0] }), /unique/],
    [
      'missing asset',
      (s) => {
        s.instances[0].asset = 'missing';
      },
      /missing asset/,
    ],
    [
      'unknown inherited asset',
      (s) => {
        s.instances[0].asset = 'constructor';
      },
      /missing asset/,
    ],
    [
      'missing source',
      (s) => {
        s.lights[0].instance = 'missing';
      },
      /missing instance/,
    ],
    [
      'missing anchor',
      (s) => {
        s.lights[0].anchor = 'missing';
      },
      /missing anchor/,
    ],
    [
      'missing target',
      (s) => {
        s.lights[0].affects = ['missing'];
      },
      /missing instance/,
    ],
    [
      'crop',
      (s) => {
        s.assets.lantern.frames[0].trim.x = 19;
      },
      /crop/,
    ],
    [
      'zero duration',
      (s) => {
        s.assets.lantern.frames[0].durationMs = 0;
      },
      /durationMs/,
    ],
    [
      'fractional scale',
      (s) => {
        s.instances[0].scale = 1.5;
      },
      /integer/,
    ],
    [
      'bad color',
      (s) => {
        s.lights[0].color = 'orange';
      },
      /RRGGBB/,
    ],
    [
      'NaN',
      (s) => {
        s.instances[0].x = NaN;
      },
      /finite/,
    ],
  ];
  for (const [label, mutate, pattern] of cases) {
    const scene = fixture();
    mutate(scene);
    assert.throws(() => validateScene(scene), pattern, label);
  }
});

test('editor source decisions round-trip without running detection during playback', () => {
  const scene = fixture(),
    before = resolveFrame(scene, 0);
  scene.authoring = {
    lightSources: [
      {
        id: 'source-1',
        instance: 'lamp',
        anchor: 'flame',
        lightId: scene.lights[0].id,
        status: 'kept',
        seedFrame: 0,
        color: '#ffcc66',
        score: 0.9,
        assetSignature: 'fixture-v1',
        observations: scene.assets.lantern.frames.map((frame) => ({
          x: frame.anchors!.flame.x,
          y: frame.anchors!.flame.y,
          enabled: frame.anchors!.flame.enabled !== false,
          confidence: 0.8,
        })),
        createdLight: false,
        previousAnchor: 'flame',
      },
    ],
  };
  assert.deepEqual(parseScene(stringifyScene(scene)), scene);
  assert.deepEqual(resolveFrame(scene, 0), before);
  const invalid = structuredClone(scene);
  invalid.authoring!.lightSources[0].observations.pop();
  assert.throws(() => validateScene(invalid), /frame count/);
  const invalidConfidence = structuredClone(scene);
  invalidConfidence.authoring!.lightSources[0].observations[0].confidence = 2;
  assert.throws(() => validateScene(invalidConfidence), /confidence/);
  const invalidLight = structuredClone(scene);
  invalidLight.authoring!.lightSources[0].lightId = 'missing';
  assert.throws(() => validateScene(invalidLight), /bound light/);
  const inconsistent = structuredClone(scene);
  inconsistent.authoring!.lightSources[0].observations[0].x += 1;
  assert.throws(() => validateScene(inconsistent), /saved frame anchor/);
  const duplicateBinding = structuredClone(scene);
  duplicateBinding.authoring!.lightSources.push({
    ...duplicateBinding.authoring!.lightSources[0],
    id: 'source-2',
  });
  assert.throws(() => validateScene(duplicateBinding), /one kept source/);
  const pending = structuredClone(scene);
  pending.authoring!.lightSources[0].status = 'pending';
  delete pending.authoring!.lightSources[0].lightId;
  assert.deepEqual(resolveFrame(validateScene(pending), 0), before);
});

test('optional post settings validate and round-trip without changing old scene data', () => {
  const original = fixture();
  assert.equal(Object.hasOwn(parseScene(stringifyScene(original)), 'post'), false);
  const before = resolveFrame(original, 0);
  for (const post of [
    {},
    { vignette: 0.38, halo: 1.2, exposure: 0.9 },
    { vignette: 1, halo: 0, exposure: 0 },
  ]) {
    const scene = { ...original, post };
    assert.deepEqual(parseScene(stringifyScene(scene)), scene);
    assert.deepEqual(resolveFrame(scene, 0), before, 'post effects belong to the renderer');
  }
  for (const post of [
    null,
    [],
    1,
    { vignette: -1 },
    { vignette: 1.01 },
    { halo: -1 },
    { halo: Infinity },
    { exposure: NaN },
    { exposure: -1 },
    { exposure: '1' },
  ]) {
    assert.throws(() => validateScene({ ...original, post }), /scene\.post/);
  }
});
