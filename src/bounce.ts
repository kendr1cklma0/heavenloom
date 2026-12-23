import type { PixelImage } from './lightDetection.ts';
import type { ResolvedFrame, ResolvedLight } from './types.ts';
import { openingFootprints } from './openings.ts';
import { rgb } from './lighting.ts';

export type SourcePixels = Readonly<Record<string, PixelImage>>;
/** A handful of source taps, once per frame. No GPU image/readback is involved.
 * Crops, mirroring, integer scale and alpha follow the scene buffer transform. */
function sample(frame: ResolvedFrame, images: SourcePixels, x: number, y: number) {
  const out = [0, 0, 0];
  for (const draw of frame.draws) {
    if (x < draw.x || y < draw.y || x >= draw.x + draw.width || y >= draw.y + draw.height) continue;
    const image = images[draw.image];
    if (!image) continue;
    let sx = Math.floor(((Math.floor(x) + 0.5 - draw.x) * draw.rect.width) / draw.width);
    const sy = Math.floor(((Math.floor(y) + 0.5 - draw.y) * draw.rect.height) / draw.height);
    if (draw.flipX) sx = draw.rect.width - 1 - sx;
    const i = ((draw.rect.y + sy) * image.width + draw.rect.x + sx) * 4,
      a = image.data[i + 3] / 255;
    for (let c = 0; c < 3; c++) out[c] = (image.data[i + c] / 255) * a + out[c] * (1 - a);
  }
  return out;
}
export function bounceUniforms(frame: ResolvedFrame, light: ResolvedLight, images: SourcePixels = {}) {
  const color = rgb(light.color),
    paint = images[frame.lightMask?.image ?? ''];
  return openingFootprints(light).map((plane) => {
    const x = Math.max(0.5, Math.min(frame.width - 0.5, plane.x)),
      y = Math.max(0.5, Math.min(frame.height - 0.5, plane.y)),
      offset = Math.min(plane.halfWidth * 0.55, 40);
    const taps = [x, Math.max(0.5, x - offset), Math.min(frame.width - 0.5, x + offset)].map((px) =>
      sample(frame, images, px, y),
    );
    let landing = 1;
    if (paint) {
      const i = (Math.floor(y) * paint.width + Math.floor(x)) * 4;
      landing =
        (frame.lightMask?.reach ? paint.data[i + 1] / 255 : 1) *
        (light.obeyDarkness ? 1 - paint.data[i] / 255 : 1);
    }
    const energy = ((light.intensity * (light.opening?.bounce ?? 0) * plane.area) / 1200) * landing;
    // Hosts without CPU source pixels use neutral diffuse reflectance. The
    // demo/native asset loaders and headless adapter supply decoded PNG pixels.
    const known = Object.keys(images).length > 0;
    return {
      geometry: [x, y, plane.halfWidth * 0.4, plane.halfHeight],
      energy: color.map((v, c) => v * energy * (known ? (taps[0][c] + taps[1][c] + taps[2][c]) / 3 : 0.3)),
    };
  });
}
