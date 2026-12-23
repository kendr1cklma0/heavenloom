import { useMemo, type ComponentType } from 'react';
import type { SkImage } from '@shopify/react-native-skia';
import { resolveFrame, validateScene, type HeavenloomScene } from './index.ts';
import {
  LIGHT_LIMIT,
  lightingUniforms,
  packLightingUniforms,
  sceneBufferKey,
  shadowBufferKey,
  selectShadowPassLights,
} from './lighting.ts';
import { hasArtLighting, packArtUniforms } from './artLighting.ts';
import { openingShapeKey, openingGeometryKey } from './openings.ts';
import { displayShader } from './displayShader.ts';
import type { SourcePixels } from './bounce.ts';
import type { FrameRequest } from './skiaFrameRenderer.ts';

export interface HeavenloomCanvasProps {
  scene: HeavenloomScene;
  images: Readonly<Record<string, SkImage>>;
  timeMs: number;
  width: number;
  height: number;
  hour?: number;
  showAnchors?: boolean;
  fit?: 'contain' | 'fill';
  sourcePixels?: SourcePixels;
}
let nextTextureVersion = 0;
function checkedImages(scene: HeavenloomScene, images: Readonly<Record<string, SkImage>>) {
  validateScene(scene);
  if (scene.lights.length > LIGHT_LIMIT)
    throw new Error(`Heavenloom: supports at most ${LIGHT_LIMIT} lights.`);
  for (const [id, asset] of Object.entries(scene.assets))
    for (const frame of asset.frames) {
      for (const key of [frame.image, frame.emissiveImage].filter((key): key is string => !!key)) {
        const image = images[key];
        if (!image) throw new Error(`Heavenloom: missing image “${key}” for ${id}.`);
        if (
          frame.rect.x + frame.rect.width > image.width() ||
          frame.rect.y + frame.rect.height > image.height()
        ) {
          throw new Error(`Heavenloom: frame ${id} extends outside image “${key}”.`);
        }
      }
    }
  if (scene.lightMask) {
    const mask = images[scene.lightMask.image];
    if (!mask || mask.width() !== scene.size.width || mask.height() !== scene.size.height)
      throw new Error('Heavenloom: light mask must match scene resolution.');
  }
  if (scene.relief) {
    const relief = images[scene.relief.image];
    if (!relief || relief.width() !== scene.size.width || relief.height() !== scene.size.height)
      throw new Error('Heavenloom: relief must match scene resolution.');
  }
}

/** The display receives only immutable pictures; cache images never enter
 * react-native-skia's deferred Player/Shader props. The platform supplies the
 * view that owns the GPU context. */
export function createHeavenloomCanvas(FrameView: ComponentType<{ request: FrameRequest }>) {
  return function HeavenloomCanvas({
    scene,
    images,
    sourcePixels,
    timeMs,
    width,
    height,
    hour,
    showAnchors,
    fit,
  }: HeavenloomCanvasProps) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
      throw new Error('Heavenloom: canvas dimensions must be finite and greater than zero.');
    if (!Number.isFinite(scene.hour) || scene.hour < 0 || scene.hour >= 24)
      throw new Error('Heavenloom: scene.hour must be in [0, 24).');
    // A day preview changes only hour. Do not re-walk masks/RLE/assets for it.
    useMemo(
      () => checkedImages(scene, images),
      [
        scene.heavenloom,
        scene.id,
        scene.assets,
        scene.instances,
        scene.lights,
        scene.size,
        scene.ambient,
        scene.post,
        scene.authoring,
        scene.lightMask,
        scene.relief,
        images,
      ],
    );
    const textureVersion = useMemo(() => ++nextTextureVersion, [images]);
    const preparationStarted = performance.now();
    const frame = resolveFrame(scene, timeMs, { hour });
    const scale = Math.min(width / frame.width, height / frame.height);
    const variant = displayShader(frame, scene.post),
      art = hasArtLighting(frame, scene.post);
    const request = {
      frame,
      images,
      textureVersion,
      width,
      height,
      scale,
      fit,
      showAnchors,
      post: scene.post,
      artKey: art ? openingShapeKey(frame) : undefined,
      variant,
      openingKey: art ? openingGeometryKey(frame) : undefined,
      artUniforms: art ? packArtUniforms(frame, scene.post, sourcePixels) : undefined,
      sceneKey: sceneBufferKey(frame),
      shadowKey: shadowBufferKey(frame, scene.post),
      hasShadows: selectShadowPassLights(frame).length > 0,
      uniforms: packLightingUniforms(lightingUniforms(frame, scale, scene.post)),
    };
    return <FrameView request={{ ...request, preparationMs: performance.now() - preparationStarted }} />;
  };
}
