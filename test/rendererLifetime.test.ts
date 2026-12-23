import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { lifetimeReplay } from './helpers/lifetimeReplay.ts';
const require = createRequire(import.meta.url),
  ck = await require('canvaskit-wasm')({
    wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
  });

test('2000 frames per mode keep every owned CanvasKit handle bounded and invalidate projection only for geometry changes', () => {
  const report = lifetimeReplay(ck);
  assert.deepEqual(
    report.runs.map((run) => [run.frames, run.refreshes, run.shapeUploads]),
    [
      [2000, 1, 1],
      [2000, 200, 0],
      [2000, 0, 0],
    ],
  );
  assert.deepEqual(report.remaining, {});
  for (const [kind, count] of Object.entries(report.counts))
    assert.equal(count.created, count.disposed, kind + ' leaked at teardown');
  assert.equal(report.counts.picture.peak, 2, 'only the current and replacement picture may coexist');
  for (const run of report.runs) {
    assert.ok(run.sceneRefreshes > 1, 'animated scene buffers must be exercised');
    assert.ok(run.shadowRefreshes > 1, 'shadow refreshes must be exercised');
  }
});

test('repeated web-style mount/publish/unmount releases the final picture and all of its native references', () => {
  for (let mount = 0; mount < 8; mount++)
    assert.deepEqual(lifetimeReplay(ck, 4).remaining, {}, 'retained native handles after mount ' + mount);
});
