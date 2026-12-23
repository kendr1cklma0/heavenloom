import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolveFrame, type Scene } from '../src/index.ts';
import {
  sceneBufferKey,
  shadowBufferKey,
  lightingUniforms,
  packLightingUniforms,
  selectShadowPassLights,
} from '../src/lighting.ts';
import { openingShapeKey, openingGeometryKey } from '../src/openings.ts';
import { packArtUniforms } from '../src/artLighting.ts';
import { renderCanvasKitFrame } from '../src/canvaskit.ts';
import { createCanvasKitGpuApi } from '../src/canvasKitGpuApi.ts';
import { createSkiaFrameRenderer, type FrameRequest } from '../src/skiaFrameRenderer.ts';
const require = createRequire(import.meta.url),
  packagePath = require.resolve('@shopify/react-native-skia/package.json');
const { JsiSkApi } = require(packagePath.replace('package.json', 'lib/commonjs/skia/web/JsiSkia.js'));
const { JsiSkImage } = require(packagePath.replace('package.json', 'lib/commonjs/skia/web/JsiSkImage.js'));
const ck = await require('canvaskit-wasm')({
  wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
});
function fixture() {
  const scene: Scene = {
    heavenloom: 1,
    id: 'lifetime',
    size: { width: 12, height: 12 },
    hour: 21,
    ambient: { day: { color: '#ffffff', intensity: 0.3 }, night: { color: '#ffffff', intensity: 0.3 } },
    assets: {
      bg: {
        sourceSize: { width: 12, height: 12 },
        pivot: { x: 0, y: 0 },
        frames: [
          {
            image: 'bg',
            rect: { x: 0, y: 0, width: 12, height: 12 },
            trim: { x: 0, y: 0 },
            durationMs: 100,
            anchors: { light: { x: 2, y: 2 } },
          },
        ],
      },
      actor: {
        sourceSize: { width: 3, height: 5 },
        pivot: { x: 1, y: 5 },
        frames: [0, 1].map((i) => ({
          image: 'actor',
          rect: { x: i * 3, y: 0, width: 3, height: 5 },
          trim: { x: 0, y: 0 },
          durationMs: 100,
        })),
      },
    },
    instances: [
      { id: 'bg', asset: 'bg', x: 0, y: 0, castShadow: false },
      { id: 'actor', asset: 'actor', x: 6, y: 8 },
    ],
    lights: [
      {
        id: 'lamp',
        instance: 'bg',
        anchor: 'light',
        radius: 30,
        softness: 0.3,
        intensity: 0.7,
        color: '#ffc080',
        shadows: true,
        side: 'back',
        flicker: 0.3,
      },
    ],
    post: { halo: 0, rim: 0.4 },
  };
  return scene;
}
function harness(web: boolean) {
  const skia = JsiSkApi(ck);
  let allocated = 0,
    disposed = 0,
    transfers = 0,
    gpuSurfaces = 0;
  const wrap = (image: any) => {
    allocated++;
    let deleted = false;
    const dispose = image.dispose.bind(image),
      shader = image.makeShaderOptions.bind(image),
      transfer = image.makeNonTextureImage.bind(image);
    image.dispose = () => {
      assert.equal(deleted, false, 'double disposal');
      deleted = true;
      disposed++;
      dispose();
    };
    image.makeShaderOptions = (...args: any[]) => {
      assert.equal(deleted, false, 'disposed image handed to makeShaderOptions');
      return shader(...args);
    };
    image.makeNonTextureImage = () => {
      transfers++;
      assert.ok(web, 'native performed GPU to CPU readback');
      return wrap(transfer());
    };
    return image;
  };
  const make = skia.Surface.Make.bind(skia.Surface);
  const surface = (w: number, h: number) => {
    const s = make(w, h),
      snapshot = s.makeImageSnapshot.bind(s);
    s.makeImageSnapshot = (...args: any[]) => wrap(snapshot(...args));
    return s;
  };
  skia.Surface.Make = surface;
  // Node has no GPU. Only this allocation adapter is raster; production shader,
  // picture recording, cache and disposal logic run unchanged through real Skia.
  skia.Surface.MakeOffscreen = (w: number, h: number) => {
    gpuSurfaces++;
    return surface(w, h);
  };
  const image = (w: number, h: number, color: number) =>
    new JsiSkImage(
      ck,
      ck.MakeImage(
        {
          width: w,
          height: h,
          colorType: ck.ColorType.RGBA_8888,
          alphaType: ck.AlphaType.Unpremul,
          colorSpace: ck.ColorSpace.SRGB,
        },
        Uint8Array.from(Array.from({ length: w * h }, () => [color, color, color, 255]).flat()),
        w * 4,
      ),
    );
  const images = { bg: image(12, 12, 100), actor: image(6, 5, 130) };
  const scene = fixture();
  const request = (ms: number): FrameRequest => {
    const frame = resolveFrame(scene, ms);
    return {
      frame,
      images,
      textureVersion: 1,
      sceneKey: sceneBufferKey(frame),
      shadowKey: shadowBufferKey(frame, scene.post),
      hasShadows: selectShadowPassLights(frame).length > 0,
      width: 24,
      height: 24,
      scale: 2,
      uniforms: packLightingUniforms(lightingUniforms(frame, 2, scene.post)),
      post: scene.post,
    };
  };
  return { skia, scene, images, request, stats: () => ({ allocated, disposed, transfers, gpuSurfaces }) };
}

test('hundreds of real shader frames keep old pictures drawable after both caches are disposed', () => {
  const h = harness(false),
    renderer = createSkiaFrameRenderer(h.skia, false),
    pictures: any[] = [];
  try {
    for (let i = 0; i < 180; i++) {
      pictures.push(renderer.render(h.request(i * 100)));
      assert.ok(renderer.metrics().sceneRefreshed);
      assert.ok(renderer.metrics().shadowRefreshed);
    }
    renderer.dispose();
    assert.equal(
      h.stats().allocated,
      h.stats().disposed,
      'all image handles released; pictures own their native refs',
    );
    const output = h.skia.Surface.Make(24, 24);
    try {
      for (const picture of pictures.toReversed()) {
        output.getCanvas().clear(h.skia.Color('transparent'));
        output.getCanvas().drawPicture(picture);
        output.flush();
        const snapshot = output.makeImageSnapshot();
        try {
          assert.ok(snapshot.readPixels(0, 0), 'old recorded draw still reads valid image pixels');
        } finally {
          snapshot.dispose();
        }
      }
    } finally {
      output.dispose();
    }
    assert.equal(h.stats().transfers, 0);
    assert.ok(h.stats().gpuSurfaces > 0);
  } finally {
    pictures.forEach((picture) => picture.dispose());
    Object.values(h.images).forEach((image: any) => image.dispose());
  }
});

test('flicker reuses shadows; caster frames, moving lights, hour and texture revisions invalidate', () => {
  const h = harness(false),
    renderer = createSkiaFrameRenderer(h.skia, false);
  const draw = (ms: number) => {
    const picture = renderer.render(h.request(ms));
    picture.dispose();
    return renderer.metrics();
  };
  try {
    assert.equal(draw(0).shadowRefreshed, true);
    for (let ms = 1; ms < 100; ms++) {
      assert.equal(draw(ms).shadowRefreshed, false);
      assert.equal(renderer.metrics().sceneRefreshed, false);
    }
    assert.equal(draw(100).shadowRefreshed, true);
    h.scene.assets.bg.frames[0].anchors!.light.x++;
    assert.equal(draw(100).shadowRefreshed, true);
    h.scene.hour++;
    assert.equal(draw(100).shadowRefreshed, true);
    const next = h.request(100);
    next.textureVersion++;
    renderer.render(next).dispose();
    assert.equal(renderer.metrics().shadowRefreshed, true);
    assert.equal(h.stats().transfers, 0);
  } finally {
    renderer.dispose();
    Object.values(h.images).forEach((image: any) => image.dispose());
  }
});

test('the explicit CPU baseline transfers the cached shadow image between GPU contexts', () => {
  const h = harness(true),
    renderer = createSkiaFrameRenderer(h.skia, true);
  try {
    renderer.render(h.request(0)).dispose();
    assert.equal(h.stats().transfers, 1);
    renderer.render(h.request(1)).dispose();
    assert.equal(h.stats().transfers, 1);
    renderer.render(h.request(100)).dispose();
    assert.equal(h.stats().transfers, 2);
  } finally {
    renderer.dispose();
    Object.values(h.images).forEach((image: any) => image.dispose());
  }
  assert.equal(h.stats().allocated, h.stats().disposed);
});
test('no-shadow draws omit the visibility texture entirely across mode switches', () => {
  const h = harness(false),
    allocate = h.skia.Surface.MakeOffscreen.bind(h.skia.Surface),
    sizes: number[][] = [];
  h.skia.Surface.MakeOffscreen = (w: number, height: number) => {
    sizes.push([w, height]);
    return allocate(w, height);
  };
  const renderer = createSkiaFrameRenderer(h.skia, false),
    pictures: any[] = [];
  try {
    for (const shadows of [false, false, true, false]) {
      h.scene.lights[0].shadows = shadows;
      pictures.push(renderer.render(h.request(0)));
      assert.equal(renderer.metrics().displayVariant, shadows ? 'legacy' : 'legacy-unshadowed');
    }
    assert.equal(sizes.filter(([w, height]) => w === 1 && height === 1).length, 0);
    renderer.dispose();
    const output = h.skia.Surface.Make(24, 24);
    try {
      for (const picture of pictures) output.getCanvas().drawPicture(picture);
      output.flush();
    } finally {
      output.dispose();
    }
  } finally {
    pictures.forEach((p) => p.dispose());
    Object.values(h.images).forEach((image: any) => image.dispose());
  }
});

test('the owned-picture compositor matches the shared CanvasKit renderer pixels', () => {
  const h = harness(false),
    renderer = createSkiaFrameRenderer(h.skia, false);
  try {
    for (const shadows of [true, false])
      for (const ms of [0, 100]) {
        h.scene.lights[0].shadows = shadows;
        const request = h.request(ms),
          picture = renderer.render(request),
          surface = h.skia.Surface.Make(24, 24);
        const reference = renderCanvasKitFrame(
          ck,
          request.frame,
          Object.fromEntries(Object.entries(h.images).map(([key, image]: [string, any]) => [key, image.ref])),
          { displayScale: 2, post: h.scene.post },
        );
        try {
          surface.getCanvas().clear(h.skia.Color('transparent'));
          surface.getCanvas().drawPicture(picture);
          surface.flush();
          const image = surface.makeImageSnapshot();
          try {
            const info = {
              width: 24,
              height: 24,
              colorType: ck.ColorType.RGBA_8888,
              alphaType: ck.AlphaType.Unpremul,
              colorSpace: ck.ColorSpace.SRGB,
            };
            assert.deepEqual(image.ref.readPixels(0, 0, info), reference.readPixels(0, 0, info));
          } finally {
            image.dispose();
          }
        } finally {
          reference.delete();
          picture.dispose();
          surface.dispose();
        }
      }
  } finally {
    renderer.dispose();
    Object.values(h.images).forEach((image: any) => image.dispose());
  }
});

test('relief relights once per direction change, matches CanvasKit, and releases every image', () => {
  for (const web of [false, true]) {
    const h = harness(web),
      renderer = createSkiaFrameRenderer(h.skia, web),
      data = new Uint8Array(12 * 12 * 4);
    for (let y = 0; y < 12; y++)
      for (let x = 0; x < 12; x++)
        data.set([128, 150, x > 4 && x < 7 && y < 9 ? 9 - y : y < 7 ? 255 : 0, 255], (y * 12 + x) * 4);
    const info = {
      width: 12,
      height: 12,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    };
    const images = Object.assign(h.images, { relief: new JsiSkImage(ck, ck.MakeImage(info, data, 48)) }) as any;
    const pixels = (draw: (canvas: any) => void) => {
      const surface = h.skia.Surface.Make(24, 24);
      surface.getCanvas().clear(h.skia.Color('transparent'));
      draw(surface.getCanvas());
      surface.flush();
      const image = surface.makeImageSnapshot(),
        out = image.ref.readPixels(0, 0, { ...info, width: 24, height: 24 });
      image.dispose();
      surface.dispose();
      return out;
    };
    try {
      const render = (hour: number, ms = 0) => {
        h.scene.hour = hour;
        const request = h.request(ms),
          picture = renderer.render(request);
        const out = pixels((canvas) => canvas.drawPicture(picture));
        picture.dispose();
        return { request, out, refreshed: !!renderer.metrics().reliefRefreshed };
      };
      const plain = render(8);
      assert.equal(plain.refreshed, false, 'scenes without relief never compile or run the pass');
      h.scene.relief = { image: 'relief' };
      const morning = render(8);
      assert.equal(morning.refreshed, true);
      assert.notDeepEqual(morning.out, plain.out);
      assert.equal(render(8, 40).refreshed, false, 'the same hour reuses the relit colors');
      const evening = render(16);
      assert.equal(evening.refreshed, true);
      assert.notDeepEqual(evening.out, morning.out);
      const reference = renderCanvasKitFrame(
        ck,
        evening.request.frame,
        Object.fromEntries(Object.entries(images).map(([key, image]: [string, any]) => [key, image.ref])),
        { displayScale: 2, post: h.scene.post },
      );
      if (!web) assert.deepEqual(evening.out, reference.readPixels(0, 0, { ...info, width: 24, height: 24 }));
      reference.delete();
      delete h.scene.relief;
      assert.deepEqual(render(8).out, plain.out, 'switching relief off gives back the old frame');
    } finally {
      renderer.dispose();
      Object.values(images).forEach((image: any) => image.dispose());
    }
    assert.equal(h.stats().allocated, h.stats().disposed);
  }
});

test('fill matches a nearest-sampled actor rectangle at rounded nonuniform sizes and reuses scene buffers', () => {
  const h = harness(false),
    renderer = createSkiaFrameRenderer(h.skia, false);
  h.scene.lights = [];
  h.scene.ambient = { day: { color: '#ffffff', intensity: 1 }, night: { color: '#ffffff', intensity: 1 } };
  try {
    const base = h.request(0),
      reference = renderCanvasKitFrame(
        ck,
        base.frame,
        Object.fromEntries(Object.entries(h.images).map(([key, image]: [string, any]) => [key, image.ref])),
      );
    try {
      for (const [width, height] of [
        [31, 42],
        [39, 52],
        [12, 12],
      ]) {
        const scale = Math.min(width / 12, height / 12);
        const request: FrameRequest = {
          ...base,
          width,
          height,
          scale,
          fit: 'fill',
          uniforms: packLightingUniforms(lightingUniforms(base.frame, scale)),
        };
        const picture = renderer.render(request),
          actual = h.skia.Surface.Make(width, height),
          expected = ck.MakeSurface(width, height),
          paint = new ck.Paint();
        try {
          actual.getCanvas().clear(h.skia.Color('transparent'));
          actual.getCanvas().drawPicture(picture);
          actual.flush();
          expected.getCanvas().clear(ck.TRANSPARENT);
          expected
            .getCanvas()
            .drawImageRectOptions(
              reference,
              ck.XYWHRect(0, 0, 12, 12),
              ck.XYWHRect(0, 0, width, height),
              ck.FilterMode.Nearest,
              ck.MipmapMode.None,
              paint,
            );
          expected.flush();
          const a = actual.makeImageSnapshot(),
            e = expected.makeImageSnapshot();
          try {
            const info = {
              width,
              height,
              colorType: ck.ColorType.RGBA_8888,
              alphaType: ck.AlphaType.Unpremul,
              colorSpace: ck.ColorSpace.SRGB,
            };
            assert.deepEqual(a.ref.readPixels(0, 0, info), e.readPixels(0, 0, info));
          } finally {
            a.dispose();
            e.delete();
          }
          if (width !== 31) assert.equal(renderer.metrics().sceneRefreshed, false);
        } finally {
          picture.dispose();
          actual.dispose();
          expected.dispose();
          paint.delete();
        }
      }
    } finally {
      reference.delete();
    }
  } finally {
    renderer.dispose();
    Object.values(h.images).forEach((image: any) => image.dispose());
  }
});

test('scheduled painted skies match both renderers through fades, masks and cache invalidation', () => {
  const h = harness(false),
    renderer = createSkiaFrameRenderer(h.skia, false);
  h.scene.instances = [
    ...(['day', 'dusk', 'night'] as const).map((time) => ({
      id: time,
      asset: 'bg',
      time,
      lit: false,
      castShadow: true,
      x: 0,
      y: 0,
    })),
    h.scene.instances[1],
  ];
  h.scene.lights = [
    {
      id: 'sun',
      type: 'directional',
      angle: 270,
      elevation: 35,
      color: '#ffffff',
      intensity: 0.7,
      softness: 0.2,
      shadows: true,
    },
  ];
  const retained: any[] = [];
  try {
    for (const grade of [false, true])
      for (const hour of [0, 5.25, 6, 6.5, 6.75, 12, 17.25, 18, 18.75, 22]) {
        h.scene.hour = hour;
        h.scene.post = { halo: 0, exposure: 0.5, contrast: grade ? 1.2 : 1, saturation: grade ? 0.5 : 1 };
        const request = h.request(0);
        if (grade) request.artUniforms = packArtUniforms(request.frame, h.scene.post);
        const picture = renderer.render(request),
          surface = h.skia.Surface.Make(24, 24);
        retained.push(picture);
        const reference = renderCanvasKitFrame(
          ck,
          request.frame,
          Object.fromEntries(Object.entries(h.images).map(([key, image]: [string, any]) => [key, image.ref])),
          { displayScale: 2, post: h.scene.post },
        );
        try {
          surface.getCanvas().clear(h.skia.Color('transparent'));
          surface.getCanvas().drawPicture(picture);
          surface.flush();
          const image = surface.makeImageSnapshot();
          try {
            const info = {
              width: 24,
              height: 24,
              colorType: ck.ColorType.RGBA_8888,
              alphaType: ck.AlphaType.Unpremul,
              colorSpace: ck.ColorSpace.SRGB,
            };
            const actual = image.ref.readPixels(0, 0, info);
            assert.deepEqual(actual, reference.readPixels(0, 0, info));
            assert.deepEqual(
              [...actual.slice(0, 4)],
              [100, 100, 100, 255],
              'painted sky unaffected by lighting, exposure or grade',
            );
          } finally {
            image.dispose();
          }
        } finally {
          reference.delete();
          surface.dispose();
        }
      }
    renderer.dispose();
    const surface = h.skia.Surface.Make(24, 24);
    try {
      for (const picture of retained) surface.getCanvas().drawPicture(picture);
      surface.flush();
    } finally {
      surface.dispose();
    }
    assert.equal(h.stats().allocated, h.stats().disposed);
  } finally {
    renderer.dispose();
    retained.forEach((picture) => picture.dispose());
    Object.values(h.images).forEach((image: any) => image.dispose());
  }
});

test('shared-context web API uses render targets only and directional shadows darken ground at both angles', () => {
  const h = harness(false),
    context = {},
    allocations: unknown[] = [];
  // Node cannot create WebGL: replace only target allocation with real raster
  // surfaces, and exercise the exact shared-context bridge + display compositor.
  const gpu = {
    ...ck,
    MakeRenderTarget(owner: unknown, info: { width: number; height: number }) {
      allocations.push(owner);
      assert.equal(owner, context);
      return ck.MakeSurface(info.width, info.height);
    },
  };
  const api = createCanvasKitGpuApi(gpu, h.skia, context, (image) => {
    const wrapped = new JsiSkImage(ck, image);
    wrapped.makeNonTextureImage = () => {
      throw new Error('Unexpected GPU readback');
    };
    return wrapped;
  });
  const renderer = createSkiaFrameRenderer(api, false);
  const capture = () => {
    const picture = renderer.render(h.request(0)),
      display = gpu.MakeRenderTarget(context, { width: 24, height: 24 });
    try {
      display.getCanvas().clear(ck.TRANSPARENT);
      display.getCanvas().drawPicture((picture as any).ref);
      display.flush();
      const image = display.makeImageSnapshot();
      try {
        return image.readPixels(0, 0, {
          width: 24,
          height: 24,
          colorType: ck.ColorType.RGBA_8888,
          alphaType: ck.AlphaType.Unpremul,
          colorSpace: ck.ColorSpace.SRGB,
        });
      } finally {
        image.delete();
      }
    } finally {
      picture.dispose();
      display.dispose();
    }
  };
  try {
    h.scene.post = { halo: 0, rim: 0, shadowStrength: 0.72, shadowSoftness: 0 };
    for (const angle of [270, 330]) {
      h.scene.lights = [
        {
          id: 'sun',
          type: 'directional',
          angle,
          elevation: 35,
          color: '#ffffff',
          intensity: 1,
          softness: 0,
          shadows: true,
        },
      ];
      const on = capture();
      h.scene.lights[0].shadows = false;
      const off = capture();
      let darkest = 0;
      for (let y = 16; y < 24; y++)
        for (let x = 4; x < 18; x++) {
          const offset = (y * 24 + x) * 4;
          darkest = Math.max(darkest, off[offset] - on[offset]);
        }
      assert.ok(darkest > 20, 'direction ' + angle + ' darkens ground beside the feet; delta=' + darkest);
    }
    assert.ok(allocations.length > 6);
  } finally {
    renderer.dispose();
    Object.values(h.images).forEach((image: any) => image.dispose());
  }
});

test('opening geometry and shape uploads stay cached through dust, flicker and caster animation', () => {
  const h = harness(false),
    renderer = createSkiaFrameRenderer(h.skia, false),
    pictures: any[] = [];
  h.scene.lights = [
    {
      id: 'sun',
      type: 'directional',
      angle: 270,
      elevation: 45,
      color: '#ffffff',
      intensity: 1,
      softness: 0,
      cycle: 'sun',
      affects: [],
    },
    {
      id: 'opening',
      type: 'opening',
      color: '#ffffff',
      intensity: 1,
      softness: 0,
      opening: {
        shape: { width: 12, height: 12, runs: [2, 2, 14, 2] },
        planes: [{ y: 8 }],
        bounce: 0.35,
        hazeDepth: 0.2,
        dust: { count: 10, speed: 1 },
      },
    },
  ];
  const draw = (ms: number) => {
    const request = h.request(ms);
    request.artKey = openingShapeKey(request.frame);
    request.openingKey = openingGeometryKey(request.frame);
    request.artUniforms = packArtUniforms(request.frame, h.scene.post);
    pictures.push(renderer.render(request));
    return renderer.metrics();
  };
  try {
    assert.equal(draw(0).openingRefreshed, true);
    assert.equal(renderer.metrics().shapeUploaded, true);
    {
      const parityRequest = h.request(0),
        surface = h.skia.Surface.Make(24, 24);
      const reference = renderCanvasKitFrame(
        ck,
        parityRequest.frame,
        Object.fromEntries(Object.entries(h.images).map(([key, image]: [string, any]) => [key, image.ref])),
        { displayScale: 2, post: h.scene.post },
      );
      try {
        surface.getCanvas().clear(h.skia.Color('transparent'));
        surface.getCanvas().drawPicture(pictures[0]);
        surface.flush();
        const image = surface.makeImageSnapshot();
        try {
          const info = {
            width: 24,
            height: 24,
            colorType: ck.ColorType.RGBA_8888,
            alphaType: ck.AlphaType.Unpremul,
            colorSpace: ck.ColorSpace.SRGB,
          };
          assert.deepEqual(image.ref.readPixels(0, 0, info), reference.readPixels(0, 0, info));
        } finally {
          image.dispose();
        }
      } finally {
        reference.delete();
        surface.dispose();
      }
    }
    for (let i = 1; i < 30; i++) {
      const metrics = draw(i * 37);
      assert.equal(metrics.openingRefreshed, false);
      assert.equal(metrics.shapeUploaded, false);
    }
    h.scene.lights[1].opening!.bounce = 0.7;
    h.scene.lights[1].opening!.hazeDepth = 0.4;
    assert.equal(draw(1200).openingRefreshed, false);
    assert.equal(renderer.metrics().shapeUploaded, false);
    h.scene.hour = 9;
    assert.equal(draw(1200).openingRefreshed, true);
    assert.equal(renderer.metrics().shapeUploaded, false);
    h.scene.lights[1].opening!.planes = [{ y: 9 }];
    assert.equal(draw(1200).openingRefreshed, true);
    assert.equal(renderer.metrics().shapeUploaded, false);
    h.scene.lights[1].opening!.planes[0].wallY = 8;
    assert.equal(draw(1200).openingRefreshed, true);
    assert.equal(renderer.metrics().shapeUploaded, false);
    h.scene.lights[1].opening!.kind = 'window';
    h.scene.lights[1].opening!.wall = 'left';
    assert.equal(draw(1200).openingRefreshed, true);
    assert.equal(renderer.metrics().shapeUploaded, false);
    assert.equal(draw(1250).openingRefreshed, false);
    h.scene.lights[1].opening!.wall = 'right';
    assert.equal(draw(1250).openingRefreshed, true);
    assert.equal(renderer.metrics().shapeUploaded, false);
    h.scene.lights[1].opening!.shape = { width: 12, height: 12, runs: [3, 2, 15, 2] };
    assert.equal(draw(1200).shapeUploaded, true);
    renderer.dispose();
    const surface = h.skia.Surface.Make(24, 24);
    try {
      for (const picture of pictures) surface.getCanvas().drawPicture(picture);
      surface.flush();
    } finally {
      surface.dispose();
    }
    assert.equal(h.stats().transfers, 0);
  } finally {
    pictures.forEach((picture) => picture.dispose());
    Object.values(h.images).forEach((image: any) => image.dispose());
  }
});
