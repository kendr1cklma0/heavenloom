import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url),
  root = require
    .resolve('@shopify/react-native-skia/package.json')
    .replace('package.json', 'lib/commonjs/skia/web/');
const { JsiSkApi } = require(root + 'JsiSkia.js');
type Counts = Record<string, { created: number; disposed: number; live: number; peak: number }>;

/** Count all owned handles, not borrowed canvases/rects or JS heap objects.
 * Uses real CanvasKit + the shipped JSI wrappers; only GPU allocation is raster. */
export function trackedSkia(ck: any) {
  const api = JsiSkApi(ck),
    counts: Counts = {},
    seen = new WeakSet<object>();
  const track = (kind: string, value: any): any => {
    if (!value || seen.has(value)) return value;
    seen.add(value);
    const count = (counts[kind] ??= { created: 0, disposed: 0, live: 0, peak: 0 });
    count.created++;
    count.live++;
    count.peak = Math.max(count.peak, count.live);
    const dispose = value.dispose.bind(value);
    let alive = true;
    value.dispose = () => {
      assert.ok(alive, 'double disposal: ' + kind);
      alive = false;
      count.disposed++;
      count.live--;
      dispose();
    };
    const returns = (method: string, resultKind: string) => {
      const original = value[method]?.bind(value);
      if (original)
        value[method] = (...args: any[]) => {
          assert.ok(alive, 'use after disposal: ' + kind);
          return track(resultKind, original(...args));
        };
    };
    if (kind === 'image') returns('makeShaderOptions', 'shader');
    if (kind === 'surface') returns('makeImageSnapshot', 'image');
    if (kind === 'effect') {
      returns('makeShader', 'shader');
      returns('makeShaderWithChildren', 'shader');
    }
    if (kind === 'recorder') returns('finishRecordingAsPicture', 'picture');
    return value;
  };
  const factory = (owner: any, name: string, kind: string) => {
    const original = owner[name].bind(owner);
    owner[name] = (...args: any[]) => track(kind, original(...args));
  };
  factory(api, 'Paint', 'paint');
  factory(api, 'PictureRecorder', 'recorder');
  factory(api.RuntimeEffect, 'Make', 'effect');
  factory(api.Data, 'fromBytes', 'data');
  factory(api.Image, 'MakeImage', 'image');
  factory(api.Image, 'MakeImageFromEncoded', 'image');
  factory(api.Surface, 'Make', 'surface');
  api.Surface.MakeOffscreen = api.Surface.Make;
  return {
    api,
    counts: () => structuredClone(counts),
    live: () =>
      Object.fromEntries(
        Object.entries(counts)
          .filter(([, v]) => v.live)
          .map(([kind, v]) => [kind, v.live]),
      ),
  };
}
