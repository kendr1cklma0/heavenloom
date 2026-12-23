import type { ResolvedFrame, ScenePost } from './types.ts';
import {
  SCENE_SKSL,
  lightingUniforms,
  packLightingUniforms,
  renderSceneBuffers,
  type SceneBufferBackend,
} from './lighting.ts';
import { FRONT_SHADOW_SKSL, GROUND_SHADOW_SKSL, PACK_SHADOW_SKSL, renderShadowMap } from './shadows.ts';
import { hasArtLighting, packArtUniforms, hasBounce } from './artLighting.ts';
import { OPENING_SKSL, openingAtlas, openingPassLayout } from './openings.ts';
import { DISPLAY_SHADERS, displayShader } from './displayShader.ts';
import type { SourcePixels } from './bounce.ts';
import { hasSkyCover, packSkyCoverUniforms, skyCoverAtlas, skyCoverReceiverAtlas } from './skyCover.ts';
import { RELIEF_SKSL } from './relief.ts';

// CanvasKit's declarations require DOM/WebGL globals. This optional platform
// boundary is intentionally structural so core Node consumers need neither.
type CanvasKitObject = any;
const sourceCache = new WeakMap<object, { width: number; height: number; data: Uint8Array }>();
/** Headless raster adapter only: decode unlit source pixels once, never a
 * scene/shadow/display surface. Live web/native receive these from the loader. */
export function canvasKitSourcePixels(ck: any, images: Readonly<Record<string, any>>): SourcePixels {
  return Object.fromEntries(
    Object.entries(images).map(([key, image]) => {
      let pixels = sourceCache.get(image);
      if (!pixels) {
        const width = image.width(),
          height = image.height();
        pixels = {
          width,
          height,
          data: new Uint8Array(
            image.readPixels(0, 0, {
              width,
              height,
              colorType: ck.ColorType.RGBA_8888,
              alphaType: ck.AlphaType.Unpremul,
              colorSpace: ck.ColorSpace.SRGB,
            }),
          ),
        };
        sourceCache.set(image, pixels!);
      }
      return [key, pixels!];
    }),
  );
}

/** Real CanvasKit rendering through the same pass shaders/layout as RN Skia.
 * The caller owns the returned image and must delete() it. Input images remain
 * owned by the host; all transient surfaces, shaders and effects are released.
 */
export function renderCanvasKitFrame(
  ck: CanvasKitObject,
  frame: ResolvedFrame,
  images: Readonly<Record<string, CanvasKitObject>>,
  options: { displayScale?: number; post?: ScenePost; sourcePixels?: SourcePixels } = {},
): CanvasKitObject {
  const scale = options.displayScale ?? 1;
  if (frame.lightMask) {
    const image = images[frame.lightMask.image];
    if (!image || image.width() !== frame.width || image.height() !== frame.height)
      throw new Error('Heavenloom: light mask must match scene resolution.');
  }
  if (frame.relief) {
    const image = images[frame.relief.image];
    if (!image || image.width() !== frame.width || image.height() !== frame.height)
      throw new Error('Heavenloom: relief must match scene resolution.');
  }
  const art = hasArtLighting(frame, options.post);
  const variant = displayShader(frame, options.post),
    hasVisibility = !variant.endsWith('-unshadowed');
  const pixels = hasBounce(frame) ? (options.sourcePixels ?? canvasKitSourcePixels(ck, images)) : undefined;
  const skyCover = hasSkyCover(frame);
  const uniforms = [
    ...packLightingUniforms(lightingUniforms(frame, scale, options.post)),
    ...(art ? packArtUniforms(frame, options.post, pixels) : []),
    ...(skyCover ? packSkyCoverUniforms(frame) : []),
  ];
  const errors: string[] = [];
  const sceneEffect = ck.RuntimeEffect.Make(SCENE_SKSL, (message: string) => errors.push(message));
  const lightEffect = ck.RuntimeEffect.Make(DISPLAY_SHADERS[variant], (message: string) =>
    errors.push(message),
  );
  const openingEffect = art
    ? ck.RuntimeEffect.Make(OPENING_SKSL, (message: string) => errors.push(message))
    : undefined;
  const shadowEffects = Object.fromEntries(
    Object.entries({ front: FRONT_SHADOW_SKSL, ground: GROUND_SHADOW_SKSL, pack: PACK_SHADOW_SKSL }).map(
      ([key, code]) => [key, ck.RuntimeEffect.Make(code, (message: string) => errors.push(message))],
    ),
  );
  if (!sceneEffect || !lightEffect || Object.values(shadowEffects).some((value) => !value)) {
    sceneEffect?.delete();
    lightEffect?.delete();
    Object.values(shadowEffects).forEach((value: any) => value?.delete());
    throw new Error(`Heavenloom: could not compile the shader: ${errors.join('\n')}`);
  }
  const backend: SceneBufferBackend<CanvasKitObject, CanvasKitObject> = {
    makeSurface(width, height) {
      const surface = ck.MakeSurface(width, height);
      if (!surface) throw new Error('Heavenloom: could not create the scene surface.');
      surface.getCanvas().clear(ck.TRANSPARENT);
      return surface;
    },
    draw(surface, rect, values, image, emission) {
      const children: CanvasKitObject[] = [];
      let shader: CanvasKitObject, paint: CanvasKitObject;
      try {
        for (const texture of [image, emission])
          children.push(
            texture.makeShaderOptions(
              ck.TileMode.Decal,
              ck.TileMode.Decal,
              ck.FilterMode.Nearest,
              ck.MipmapMode.None,
            ),
          );
        shader = sceneEffect.makeShaderWithChildren(values, children);
        paint = new ck.Paint();
        paint.setShader(shader);
        paint.setAntiAlias(false);
        surface.getCanvas().drawRect(ck.XYWHRect(...rect), paint);
      } finally {
        paint?.delete();
        shader?.delete();
        children.forEach((child) => child.delete());
      }
    },
    snapshot(surface) {
      surface.flush();
      return surface.makeImageSnapshot();
    },
    disposeImage(image) {
      image.delete();
    },
    disposeSurface(surface) {
      surface.dispose();
    },
  };
  let buffers: { albedo: CanvasKitObject; mask: CanvasKitObject; casters?: CanvasKitObject } | undefined;
  let shadowSurface: CanvasKitObject, shadowMap: CanvasKitObject;
  let output: CanvasKitObject, paint: CanvasKitObject, shader: CanvasKitObject;
  let openingSurface: CanvasKitObject, openingSource: CanvasKitObject, openingMap: CanvasKitObject;
  let canopyMap: CanvasKitObject, coverReceivers: CanvasKitObject;
  let relitMap: CanvasKitObject;
  const children: CanvasKitObject[] = [];
  try {
    buffers = renderSceneBuffers(frame, images, backend);
    if (frame.relief) relitMap = relightCanvasKit(ck, frame, buffers.albedo, images[frame.relief.image]);
    if (art && frame.lights.some((light) => light.opening)) {
      if (!openingEffect)
        throw new Error('Heavenloom: could not compile aperture shader: ' + errors.join('\n'));
      const atlas = openingAtlas(frame);
      openingSource = ck.MakeImage(
        {
          width: atlas.width,
          height: atlas.height,
          colorType: ck.ColorType.RGBA_8888,
          alphaType: ck.AlphaType.Premul,
          colorSpace: ck.ColorSpace.SRGB,
        },
        atlas.pixels,
        atlas.width * 4,
      );
      openingSurface = backend.makeSurface(atlas.width, atlas.height);
      const source = openingSource.makeShaderOptions(
        ck.TileMode.Decal,
        ck.TileMode.Decal,
        ck.FilterMode.Nearest,
        ck.MipmapMode.None,
      );
      try {
        for (const item of openingPassLayout(frame)) {
          const shader = openingEffect.makeShaderWithChildren(item.uniforms, [source]),
            paint = new ck.Paint();
          try {
            paint.setShader(shader);
            paint.setAntiAlias(false);
            openingSurface.getCanvas().drawRect(ck.XYWHRect(...item.rect), paint);
          } finally {
            shader.delete();
            paint.delete();
          }
        }
        openingSurface.flush();
        openingMap = openingSurface.makeImageSnapshot();
      } finally {
        source.delete();
      }
    }
    shadowSurface = backend.makeSurface(frame.width * 2, frame.height * 3);
    shadowMap = renderShadowMap(
      shadowSurface,
      frame,
      images,
      buffers.mask,
      buffers.casters ?? buffers.mask,
      {
        clear(surface) {
          surface.getCanvas().clear(ck.WHITE);
        },
        draw(surface, rect, kind, values, textures, darken) {
          const shaders = textures.map((texture) =>
            texture.makeShaderOptions(
              ck.TileMode.Decal,
              ck.TileMode.Decal,
              ck.FilterMode.Nearest,
              ck.MipmapMode.None,
            ),
          );
          const effect = shadowEffects[kind],
            paint = new ck.Paint();
          const shader = effect.makeShaderWithChildren(values, shaders);
          try {
            paint.setShader(shader);
            paint.setAntiAlias(false);
            paint.setBlendMode(darken ? ck.BlendMode.Darken : ck.BlendMode.Src);
            surface.getCanvas().drawRect(ck.XYWHRect(...rect), paint);
          } finally {
            paint.delete();
            shader.delete();
            shaders.forEach((child) => child.delete());
          }
        },
        snapshot(surface, rect) {
          surface.flush();
          return surface.makeImageSnapshot(rect ? ck.XYWHRect(...rect) : undefined);
        },
        disposeImage(image) {
          image.delete();
        },
      },
      options.post,
    );
    output = backend.makeSurface(Math.round(frame.width * scale), Math.round(frame.height * scale));
    for (const image of [relitMap ?? buffers.albedo, buffers.mask, ...(hasVisibility ? [shadowMap] : [])])
      children.push(
        image.makeShaderOptions(
          image === shadowMap ? ck.TileMode.Clamp : ck.TileMode.Decal,
          image === shadowMap ? ck.TileMode.Clamp : ck.TileMode.Decal,
          image === shadowMap ? ck.FilterMode.Linear : ck.FilterMode.Nearest,
          ck.MipmapMode.None,
        ),
      );
    if (art)
      for (const image of [
        images[frame.lightMask?.image ?? ''] ?? buffers.mask,
        ...(openingMap ? [openingMap] : []),
      ])
        children.push(
          image.makeShaderOptions(
            ck.TileMode.Decal,
            ck.TileMode.Decal,
            image === openingMap ? ck.FilterMode.Linear : ck.FilterMode.Nearest,
            ck.MipmapMode.None,
          ),
        );
    if (skyCover) {
      const owners = skyCoverReceiverAtlas(frame);
      coverReceivers = ck.MakeImage(
        {
          width: owners.width,
          height: owners.height,
          colorType: ck.ColorType.RGBA_8888,
          alphaType: ck.AlphaType.Premul,
          colorSpace: ck.ColorSpace.SRGB,
        },
        owners.pixels,
        owners.width * 4,
      );
      if (frame.skyCovers?.some((cover) => cover.canopy?.area)) {
        const atlas = skyCoverAtlas(frame);
        canopyMap = ck.MakeImage(
          {
            width: atlas.width,
            height: atlas.height,
            colorType: ck.ColorType.RGBA_8888,
            alphaType: ck.AlphaType.Premul,
            colorSpace: ck.ColorSpace.SRGB,
          },
          atlas.pixels,
          atlas.width * 4,
        );
      }
      children.push(
        (canopyMap ?? buffers.mask).makeShaderOptions(
          ck.TileMode.Decal,
          ck.TileMode.Decal,
          ck.FilterMode.Nearest,
          ck.MipmapMode.None,
        ),
      );
      children.push(
        coverReceivers.makeShaderOptions(
          ck.TileMode.Decal,
          ck.TileMode.Decal,
          ck.FilterMode.Nearest,
          ck.MipmapMode.None,
        ),
      );
    }
    if (uniforms.length !== lightEffect.getUniformFloatCount())
      throw new Error('Heavenloom: uniform layout mismatch.');
    shader = lightEffect.makeShaderWithChildren(uniforms, children);
    paint = new ck.Paint();
    paint.setShader(shader);
    paint.setAntiAlias(false);
    output.getCanvas().drawRect(ck.XYWHRect(0, 0, frame.width * scale, frame.height * scale), paint);
    output.flush();
    return output.makeImageSnapshot();
  } finally {
    paint?.delete();
    shader?.delete();
    children.forEach((child) => child.delete());
    output?.dispose();
    shadowMap?.delete();
    shadowSurface?.dispose();
    buffers?.albedo.delete();
    buffers?.mask.delete();
    buffers?.casters?.delete();
    sceneEffect.delete();
    lightEffect.delete();
    Object.values(shadowEffects).forEach((value: any) => value.delete());
    openingEffect?.delete();
    openingMap?.delete();
    openingSurface?.dispose();
    openingSource?.delete();
    canopyMap?.delete();
    coverReceivers?.delete();
    relitMap?.delete();
  }
}

function relightCanvasKit(
  ck: CanvasKitObject,
  frame: ResolvedFrame,
  albedo: CanvasKitObject,
  relief: CanvasKitObject,
): CanvasKitObject {
  const errors: string[] = [];
  const effect = ck.RuntimeEffect.Make(RELIEF_SKSL, (message: string) => errors.push(message));
  if (!effect) throw new Error('Heavenloom: could not compile the relief shader: ' + errors.join('\n'));
  let surface: CanvasKitObject, shader: CanvasKitObject, paint: CanvasKitObject;
  const children: CanvasKitObject[] = [];
  try {
    if (frame.relief!.uniforms.length !== effect.getUniformFloatCount())
      throw new Error('Heavenloom: relief uniform layout mismatch.');
    surface = ck.MakeSurface(frame.width, frame.height);
    if (!surface) throw new Error('Heavenloom: could not create the relief surface.');
    surface.getCanvas().clear(ck.TRANSPARENT);
    for (const image of [albedo, relief])
      children.push(
        image.makeShaderOptions(
          ck.TileMode.Decal,
          ck.TileMode.Decal,
          ck.FilterMode.Nearest,
          ck.MipmapMode.None,
        ),
      );
    shader = effect.makeShaderWithChildren(frame.relief!.uniforms, children);
    paint = new ck.Paint();
    paint.setShader(shader);
    paint.setAntiAlias(false);
    surface.getCanvas().drawRect(ck.XYWHRect(0, 0, frame.width, frame.height), paint);
    surface.flush();
    return surface.makeImageSnapshot();
  } finally {
    paint?.delete();
    shader?.delete();
    children.forEach((child) => child.delete());
    surface?.dispose();
    effect.delete();
  }
}
