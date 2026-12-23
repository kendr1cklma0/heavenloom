import type { Skia as SkiaApi, SkImage, SkPicture, SkSurface } from '@shopify/react-native-skia';
import type { ResolvedFrame, ScenePost } from './types.ts';
import { LIGHTING_SKSL, SCENE_SKSL, renderSceneBuffers } from './lighting.ts';
import { FRONT_SHADOW_SKSL, GROUND_SHADOW_SKSL, PACK_SHADOW_SKSL, renderShadowMap } from './shadows.ts';
import { createFrameCache } from './frameCache.ts';
import { hasBounce } from './artLighting.ts';
import { DISPLAY_SHADERS, type DisplayShader } from './displayShader.ts';
import { OPENING_SKSL, openingAtlas, openingPassLayout, selectionBounds } from './openings.ts';
import { RELIEF_SKSL } from './relief.ts';
import { packSkyCoverUniforms, skyCoverAtlas, skyCoverReceiverAtlas } from './skyCover.ts';

export interface FrameRequest {
  frame: ResolvedFrame;
  images: Readonly<Record<string, SkImage>>;
  textureVersion: number;
  sceneKey: string;
  shadowKey: string;
  hasShadows: boolean;
  width: number;
  height: number;
  scale: number;
  fit?: 'contain' | 'fill';
  uniforms: number[];
  post?: ScenePost;
  showAnchors?: boolean;
  artKey?: string;
  openingKey?: string;
  artUniforms?: number[];
  variant?: DisplayShader;
  preparationMs?: number;
}
export interface FrameMetrics {
  coverReceiversUploaded?: boolean;
  canopyUploaded?: boolean;
  reliefRefreshed?: boolean;
  displayVariant?: DisplayShader;
  displayShaderHash?: string;
  displayCompileCount?: number;
  openingMs: number;
  openingRefreshed: boolean;
  shapeUploaded: boolean;
  rendererMs: number;
  shadowMs: number;
  shadowRefreshed: boolean;
  sceneRefreshed: boolean;
  sceneSetupMs: number;
  sceneDrawMs: number;
  sceneSnapshotMs: number;
  sceneSurfaceMs: number;
  sceneReadbackMs: number;
  shadowReadbackMs: number;
}

/** Construct/run/dispose on the drawing runtime. Native callers run this on
 * the UI thread: MakeOffscreen then uses the visible view's Metal context.
 * No SkImage is ever published to a React/Player display list. */
export function createSkiaFrameRenderer(Skia: typeof SkiaApi, legacyWeb: boolean) {
  'worklet';
  // Numeric enum values are the public Skia 2.14 Tile/Filter/Mipmap/Blend modes.
  const decal = 3,
    clamp = 0,
    nearest = 0,
    linear = 1,
    noMipmap = 0,
    src = 1,
    darken = 16;
  const lightEffect = Skia.RuntimeEffect.Make(LIGHTING_SKSL);
  const sceneEffect = Skia.RuntimeEffect.Make(SCENE_SKSL);
  const front = Skia.RuntimeEffect.Make(FRONT_SHADOW_SKSL);
  const ground = Skia.RuntimeEffect.Make(GROUND_SHADOW_SKSL);
  const pack = Skia.RuntimeEffect.Make(PACK_SHADOW_SKSL);
  if (!lightEffect || !sceneEffect || !front || !ground || !pack)
    throw new Error('Heavenloom: could not compile frame shaders.');
  let target: SkSurface | null = null,
    targetWidth = 0,
    targetHeight = 0;
  let sceneRevision = 0;
  let metrics: FrameMetrics = {
    openingMs: 0,
    openingRefreshed: false,
    shapeUploaded: false,
    rendererMs: 0,
    shadowMs: 0,
    shadowRefreshed: false,
    sceneRefreshed: false,
    sceneSetupMs: 0,
    sceneDrawMs: 0,
    sceneSnapshotMs: 0,
    sceneSurfaceMs: 0,
    sceneReadbackMs: 0,
    shadowReadbackMs: 0,
  };
  const sceneCache = createFrameCache<ReturnType<typeof renderSceneBuffers<SkImage, SkSurface>>>(
    (buffers) => {
      buffers.albedo.dispose();
      buffers.mask.dispose();
      buffers.casters?.dispose();
    },
  );
  const shadowCache = createFrameCache<SkImage>((image) => image.dispose());
  const receiverCache = createFrameCache<SkImage>((image) => image.dispose());
  const canopyCache = createFrameCache<SkImage>((image) => image.dispose());
  const relitCache = createFrameCache<SkImage>((image) => image.dispose());
  let apertureEffect: ReturnType<typeof Skia.RuntimeEffect.Make>;
  let reliefEffect: ReturnType<typeof Skia.RuntimeEffect.Make>;
  const effects: Partial<Record<DisplayShader, ReturnType<typeof Skia.RuntimeEffect.Make>>> = {
    legacy: lightEffect,
  };
  const hashes: Partial<Record<DisplayShader, string>> = {};
  let compileCount = 1;
  const shapeCache = createFrameCache<{ image: SkImage; bounds: ReturnType<typeof selectionBounds>[] }>(
    (value) => value.image.dispose(),
  );
  const apertureCache = createFrameCache<SkImage>((image) => image.dispose());
  const makeSurface = (width: number, height: number, gpu: boolean) => {
    const surface = gpu ? Skia.Surface.MakeOffscreen(width, height) : Skia.Surface.Make(width, height);
    if (!surface) throw new Error('Heavenloom: could not create frame surface.');
    return surface;
  };
  const sceneBackend = {
    makeSurface(width: number, height: number) {
      // Native uses the UI Metal context; live web injects its display GL
      // context through canvasKitGpuApi. Raster is only the explicit baseline
      // diagnostic (and the headless CanvasKit test adapter).
      const started = performance.now();
      const surface = makeSurface(width, height, !legacyWeb);
      surface.getCanvas().clear(Skia.Color('transparent'));
      metrics.sceneSurfaceMs += performance.now() - started;
      return surface;
    },
    draw(surface: SkSurface, rect: number[], values: number[], image: SkImage, emission: SkImage) {
      const setupStarted = performance.now();
      const children = [image, emission].map((texture) =>
        texture.makeShaderOptions(decal, decal, nearest, noMipmap),
      );
      const shader = sceneEffect.makeShaderWithChildren(values, children),
        paint = Skia.Paint();
      try {
        paint.setShader(shader);
        paint.setAntiAlias(false);
        metrics.sceneSetupMs += performance.now() - setupStarted;
        const started = performance.now();
        surface.getCanvas().drawRect(Skia.XYWHRect(rect[0], rect[1], rect[2], rect[3]), paint);
        metrics.sceneDrawMs += performance.now() - started;
      } finally {
        paint.dispose();
        shader.dispose();
        children.forEach((child) => child.dispose());
      }
    },
    snapshot(surface: SkSurface) {
      const started = performance.now();
      surface.flush();
      const image = surface.makeImageSnapshot();
      metrics.sceneSnapshotMs += performance.now() - started;
      return image;
    },
    disposeImage(image: SkImage) {
      image.dispose();
    },
    disposeSurface(surface: SkSurface) {
      surface.dispose();
    },
  };
  const shadowBackend = {
    clear(surface: SkSurface) {
      surface.getCanvas().clear(Skia.Color('white'));
    },
    draw(
      surface: SkSurface,
      rect: number[],
      kind: 'front' | 'ground' | 'pack',
      values: number[],
      textures: SkImage[],
      useDarken?: boolean,
    ) {
      const children = textures.map((texture) => texture.makeShaderOptions(decal, decal, nearest, noMipmap));
      const shader = { front, ground, pack }[kind].makeShaderWithChildren(values, children),
        paint = Skia.Paint();
      try {
        paint.setShader(shader);
        paint.setAntiAlias(false);
        paint.setBlendMode(useDarken ? darken : src);
        surface.getCanvas().drawRect(Skia.XYWHRect(rect[0], rect[1], rect[2], rect[3]), paint);
      } finally {
        paint.dispose();
        shader.dispose();
        children.forEach((child) => child.dispose());
      }
    },
    snapshot(surface: SkSurface, rect?: number[]) {
      surface.flush();
      return surface.makeImageSnapshot(rect ? Skia.XYWHRect(rect[0], rect[1], rect[2], rect[3]) : undefined);
    },
    disposeImage(image: SkImage) {
      image.dispose();
    },
  };
  return {
    render(request: FrameRequest): SkPicture {
      const started = performance.now();
      metrics = {
        openingMs: 0,
        openingRefreshed: false,
        shapeUploaded: false,
        rendererMs: 0,
        shadowMs: 0,
        shadowRefreshed: false,
        sceneRefreshed: false,
        sceneSetupMs: 0,
        sceneDrawMs: 0,
        sceneSnapshotMs: 0,
        sceneSurfaceMs: 0,
        sceneReadbackMs: 0,
        shadowReadbackMs: 0,
      };
      const buffers = sceneCache.acquire(request.textureVersion + ':' + request.sceneKey, () => {
        metrics.sceneRefreshed = true;
        sceneRevision++;
        return renderSceneBuffers(request.frame, request.images, sceneBackend);
      });
      let shadow: ReturnType<typeof shadowCache.acquire> | undefined;
      let receivers: ReturnType<typeof receiverCache.acquire> | undefined;
      let canopy: ReturnType<typeof canopyCache.acquire> | undefined;
      let relit: ReturnType<typeof relitCache.acquire> | undefined;
      let shape: ReturnType<typeof shapeCache.acquire> | undefined,
        aperture: ReturnType<typeof apertureCache.acquire> | undefined;
      try {
        const relief = request.frame.relief;
        if (relief) {
          relit = relitCache.acquire(
            request.textureVersion + ':' + sceneRevision + ':' + relief.key,
            () => {
              metrics.reliefRefreshed = true;
              reliefEffect ??= Skia.RuntimeEffect.Make(RELIEF_SKSL);
              if (!reliefEffect) throw new Error('Heavenloom: could not compile the relief shader.');
              const { width, height } = request.frame;
              const surface = makeSurface(width, height, !legacyWeb);
              const children = [buffers.value.albedo, request.images[relief.image]].map((image) =>
                image.makeShaderOptions(decal, decal, nearest, noMipmap),
              );
              const shader = reliefEffect.makeShaderWithChildren(relief.uniforms, children),
                paint = Skia.Paint();
              try {
                surface.getCanvas().clear(Skia.Color('transparent'));
                paint.setShader(shader);
                paint.setAntiAlias(false);
                surface.getCanvas().drawRect(Skia.XYWHRect(0, 0, width, height), paint);
                surface.flush();
                return surface.makeImageSnapshot();
              } finally {
                paint.dispose();
                shader.dispose();
                children.forEach((child) => child.dispose());
                surface.dispose();
              }
            },
          );
        } else relitCache.dispose();
        const skyCover = !!request.frame.skyCovers?.length;
        if (skyCover) {
          receivers = receiverCache.acquire(request.frame.skyCoverReceiverKey!, () => {
            metrics.coverReceiversUploaded = true;
            const atlas = skyCoverReceiverAtlas(request.frame),
              data = Skia.Data.fromBytes(atlas.pixels);
            try {
              const image = Skia.Image.MakeImage(
                { width: atlas.width, height: atlas.height, colorType: 4, alphaType: 2 },
                data,
                atlas.width * 4,
              );
              if (!image) throw new Error('Heavenloom: could not upload sky cover receivers.');
              return image;
            } finally {
              data.dispose();
            }
          });
        } else receiverCache.dispose();
        if (request.frame.skyCovers?.some((cover) => cover.canopy?.area)) {
          canopy = canopyCache.acquire(request.frame.skyCoverAreaKey!, () => {
            metrics.canopyUploaded = true;
            const atlas = skyCoverAtlas(request.frame),
              data = Skia.Data.fromBytes(atlas.pixels);
            try {
              const image = Skia.Image.MakeImage(
                { width: atlas.width, height: atlas.height, colorType: 4, alphaType: 2 },
                data,
                atlas.width * 4,
              );
              if (!image) throw new Error('Heavenloom: could not upload canopy area.');
              return image;
            } finally {
              data.dispose();
            }
          });
        } else canopyCache.dispose();
        if (request.artKey !== undefined && request.frame.lights.some((light) => light.opening)) {
          apertureEffect ??= Skia.RuntimeEffect.Make(OPENING_SKSL);
          if (!apertureEffect) throw new Error('Heavenloom: could not compile opening shaders.');
          shape = shapeCache.acquire(request.artKey, () => {
            metrics.shapeUploaded = true;
            const atlas = openingAtlas(request.frame),
              data = Skia.Data.fromBytes(atlas.pixels);
            try {
              const image = Skia.Image.MakeImage(
                { width: atlas.width, height: atlas.height, colorType: 4, alphaType: 2 },
                data,
                atlas.width * 4,
              );
              if (!image) throw new Error('Heavenloom: could not upload opening selection.');
              return {
                image,
                bounds: request.frame.lights
                  .filter((light) => light.opening)
                  .map((light) => selectionBounds(light.opening!.shape)),
              };
            } finally {
              data.dispose();
            }
          });
          aperture = apertureCache.acquire(request.artKey + ':' + request.openingKey, () => {
            const openingStarted = performance.now();
            metrics.openingRefreshed = true;
            const surface = makeSurface(
              request.frame.width,
              request.frame.height * Math.max(1, shape!.value.bounds.length),
              !legacyWeb,
            );
            const source = shape!.value.image.makeShaderOptions(decal, decal, nearest, noMipmap);
            try {
              surface.getCanvas().clear(Skia.Color('black'));
              for (const item of openingPassLayout(request.frame, shape!.value.bounds)) {
                const shader = apertureEffect!.makeShaderWithChildren(item.uniforms, [source]),
                  paint = Skia.Paint();
                try {
                  paint.setShader(shader);
                  paint.setAntiAlias(false);
                  surface
                    .getCanvas()
                    .drawRect(Skia.XYWHRect(item.rect[0], item.rect[1], item.rect[2], item.rect[3]), paint);
                } finally {
                  paint.dispose();
                  shader.dispose();
                }
              }
              surface.flush();
              const snapshot = surface.makeImageSnapshot();
              metrics.openingMs = performance.now() - openingStarted;
              return snapshot;
            } finally {
              source.dispose();
              surface.dispose();
            }
          });
        } else {
          shapeCache.dispose();
          apertureCache.dispose();
        }
        if (request.hasShadows) {
          shadow = shadowCache.acquire(
            request.textureVersion + ':' + sceneRevision + ':' + request.shadowKey,
            () => {
              metrics.shadowRefreshed = true;
              const startedShadow = performance.now();
              const { width: w, height: h } = request.frame;
              if (!target || targetWidth !== w || targetHeight !== h) {
                target?.dispose();
                target = makeSurface(w * 2, h * 3, true);
                targetWidth = w;
                targetHeight = h;
              }
              const snapshot = renderShadowMap(
                target,
                request.frame,
                request.images,
                buffers.value.mask,
                buffers.value.casters ?? buffers.value.mask,
                shadowBackend,
                request.post,
              );
              let image = snapshot;
              if (legacyWeb) {
                // Diagnostic CPU baseline only: RN Skia's stock MakeOffscreen
                // creates a distinct GL context. Live web/native instead share
                // the display context and sample the GPU snapshot directly.
                try {
                  const transferStarted = performance.now();
                  const transferred = snapshot.makeNonTextureImage();
                  metrics.shadowReadbackMs += performance.now() - transferStarted;
                  if (!transferred) throw new Error('Heavenloom: web shadow transfer failed.');
                  image = transferred;
                } finally {
                  if (image !== snapshot) snapshot.dispose();
                }
              }
              metrics.shadowMs = performance.now() - startedShadow;
              return image;
            },
          );
        } else shadowCache.dispose();
        const base = request.artUniforms
          ? hasBounce(request.frame)
            ? 'bounce'
            : request.frame.lights.some((light) => light.opening)
              ? 'art'
              : 'mask'
          : 'legacy';
        const plain: DisplayShader = request.hasShadows ? base : `${base}-unshadowed`;
        const variant: DisplayShader = request.variant ?? (skyCover ? `sky-${plain}` : plain);
        if (!effects[variant]) {
          effects[variant] = Skia.RuntimeEffect.Make(DISPLAY_SHADERS[variant]);
          compileCount++;
        }
        const effect = effects[variant];
        if (!effect) throw new Error('Heavenloom: could not compile ' + variant + ' display shader.');
        if (!hashes[variant]) {
          let hash = 2166136261;
          const code = DISPLAY_SHADERS[variant];
          for (let i = 0; i < code.length; i++) hash = Math.imul(hash ^ code.charCodeAt(i), 16777619);
          hashes[variant] = (hash >>> 0).toString(16);
        }
        metrics.displayVariant = variant;
        metrics.displayShaderHash = hashes[variant];
        metrics.displayCompileCount = compileCount;
        // A no-shadow program has no visibility child or sample instructions.
        const textures = [relit?.value ?? buffers.value.albedo, buffers.value.mask];
        if (shadow) textures.push(shadow.value);
        if (request.artUniforms)
          textures.push(request.images[request.frame.lightMask?.image ?? ''] ?? buffers.value.mask);
        if (aperture) textures.push(aperture.value);
        if (skyCover) textures.push(canopy?.value ?? buffers.value.mask, receivers!.value);
        const children = textures.map((image) =>
          image.makeShaderOptions(
            image === shadow?.value ? clamp : decal,
            image === shadow?.value ? clamp : decal,
            image === shadow?.value || image === aperture?.value ? linear : nearest,
            noMipmap,
          ),
        );
        const values = [
          ...request.uniforms,
          ...(request.artUniforms ?? []),
          ...(skyCover ? packSkyCoverUniforms(request.frame) : []),
        ];
        const shader = effect.makeShaderWithChildren(values, children),
          paint = Skia.Paint(),
          recorder = Skia.PictureRecorder();
        try {
          const canvas = recorder.beginRecording(Skia.XYWHRect(0, 0, request.width, request.height));
          // Transform the shader's coordinates, never a rasterized display image.
          // Fill lets hosts share an exact rounded destination with other layers.
          if (request.fit === 'fill')
            canvas.scale(
              request.width / (request.frame.width * request.scale),
              request.height / (request.frame.height * request.scale),
            );
          else
            canvas.translate(
              (request.width - request.frame.width * request.scale) / 2,
              (request.height - request.frame.height * request.scale) / 2,
            );
          paint.setShader(shader);
          paint.setAntiAlias(false);
          canvas.drawRect(
            Skia.XYWHRect(0, 0, request.frame.width * request.scale, request.frame.height * request.scale),
            paint,
          );
          if (request.showAnchors) {
            canvas.save();
            canvas.scale(request.scale, request.scale);
            canvas.clipRect(Skia.XYWHRect(0, 0, request.frame.width, request.frame.height), 1, false);
            paint.setShader(null);
            paint.setColor(Skia.Color('#f8d36e'));
            paint.setStyle(1);
            paint.setStrokeWidth(1);
            for (const draw of request.frame.draws)
              for (const anchor of Object.values(draw.anchors)) {
                canvas.drawCircle(anchor.x, anchor.y, 3, paint);
                canvas.drawLine(anchor.x - 4, anchor.y, anchor.x + 4, anchor.y, paint);
                canvas.drawLine(anchor.x, anchor.y - 4, anchor.x, anchor.y + 4, paint);
              }
            canvas.restore();
          }
          const picture = recorder.finishRecordingAsPicture();
          metrics.rendererMs = performance.now() - started;
          return picture;
        } finally {
          recorder.dispose();
          paint.dispose();
          shader.dispose();
          children.forEach((child) => child.dispose());
        }
      } finally {
        receivers?.release();
        canopy?.release();
        relit?.release();
        aperture?.release();
        shape?.release();
        shadow?.release();
        buffers.release();
      }
    },
    metrics() {
      return metrics;
    },
    dispose() {
      sceneCache.dispose();
      shadowCache.dispose();
      target?.dispose();
      target = null;
      Object.values(effects).forEach((effect) => effect?.dispose());
      sceneEffect.dispose();
      front.dispose();
      ground.dispose();
      pack.dispose();
      receiverCache.dispose();
      canopyCache.dispose();
      relitCache.dispose();
      reliefEffect?.dispose();
      shapeCache.dispose();
      apertureCache.dispose();
      apertureEffect?.dispose();
    },
  };
}
