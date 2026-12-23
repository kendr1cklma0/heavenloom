import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ambientAt, parseScene, stringifyScene, validateScene, type Scene } from '../src/index.ts';
test('optional dusk palette has smooth hue transitions and long stable-value day/night plateaus', () => {
  const scene: Scene = {
    heavenloom: 1,
    id: 'palette',
    size: { width: 2, height: 2 },
    hour: 12,
    ambient: {
      day: { color: '#aebfdb', intensity: 0.8 },
      dusk: { color: '#b2a4d6', intensity: 0.8 },
      night: { color: '#849bce', intensity: 0.7 },
    },
    assets: {},
    instances: [],
    lights: [],
    post: { shadowTintDusk: '#b2a4d6', shadowTintNight: '#849bce' },
  };
  assert.deepEqual(ambientAt(scene, 9), scene.ambient.day);
  assert.deepEqual(ambientAt(scene, 15), scene.ambient.day);
  assert.deepEqual(ambientAt(scene, 18), scene.ambient.dusk);
  assert.deepEqual(ambientAt(scene, 23), scene.ambient.night);
  let previous = ambientAt(scene, 0);
  for (let h = 0.25; h <= 24; h += 0.25) {
    const current = ambientAt(scene, h);
    assert.ok(Math.abs(current.intensity - previous.intensity) < 0.03);
    for (const i of [1, 3, 5])
      assert.ok(
        Math.abs(parseInt(current.color.slice(i, i + 2), 16) - parseInt(previous.color.slice(i, i + 2), 16)) <
          14,
      );
    previous = current;
  }
  assert.deepEqual(parseScene(stringifyScene(scene)), scene);
  scene.ambient.dusk!.color = 'blue';
  assert.throws(() => validateScene(scene), /dusk.color/);
});
