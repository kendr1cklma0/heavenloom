import type { ResolvedFrame, ScenePost } from './types.ts';
import { LIGHTING_SKSL, selectShadowPassLights } from './lighting.ts';
import {
  ART_LIGHTING_SKSL,
  BOUNCE_LIGHTING_SKSL,
  MASK_LIGHTING_SKSL,
  hasArtLighting,
  hasBounce,
} from './artLighting.ts';
import { hasSkyCover, withSkyCover } from './skyCover.ts';

/** Omitted features are absent from the GPU program, not merely zeroed.
 * In particular an unshadowed draw binds no visibility texture at all. */
function withoutVisibility(code: string) {
  const start = code.indexOf('    if (channel >= 0.0) {'),
    end = code.indexOf('    shaftVisibility = visibility;', start);
  if (start < 0 || end < start) throw new Error('Heavenloom: visibility shader marker changed.');
  return (code.slice(0, start) + code.slice(end)).replace('uniform shader shadowMap;\n', '');
}
const BASE_SHADERS = {
  legacy: LIGHTING_SKSL,
  mask: MASK_LIGHTING_SKSL,
  art: ART_LIGHTING_SKSL,
  bounce: BOUNCE_LIGHTING_SKSL,
  'legacy-unshadowed': withoutVisibility(LIGHTING_SKSL),
  'mask-unshadowed': withoutVisibility(MASK_LIGHTING_SKSL),
  'art-unshadowed': withoutVisibility(ART_LIGHTING_SKSL),
  'bounce-unshadowed': withoutVisibility(BOUNCE_LIGHTING_SKSL),
};
type BaseShader = keyof typeof BASE_SHADERS;
export const DISPLAY_SHADERS = {
  ...BASE_SHADERS,
  ...(Object.fromEntries(
    Object.entries(BASE_SHADERS).map(([name, code]) => [`sky-${name}`, withSkyCover(code)]),
  ) as Record<`sky-${BaseShader}`, string>),
};
export type DisplayShader = keyof typeof DISPLAY_SHADERS;
export function displayShader(frame: ResolvedFrame, post?: ScenePost): DisplayShader {
  const base = hasArtLighting(frame, post)
    ? hasBounce(frame)
      ? 'bounce'
      : frame.lights.some((light) => light.opening)
        ? 'art'
        : 'mask'
    : 'legacy';
  const variant: BaseShader = selectShadowPassLights(frame).length ? base : `${base}-unshadowed`;
  return hasSkyCover(frame) ? `sky-${variant}` : variant;
}
