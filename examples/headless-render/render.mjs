// Renders one example scene at several hours into one PNG.
// Needs Node only: no browser, no React and no GPU.
//   node examples/headless-render/render.mjs [street|folder in shared/] [output.png] [scale]
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parseScene, resolveFrame } from 'heavenloom';
import { renderCanvasKitFrame } from 'heavenloom/canvaskit';
import { createImages, createScene } from '../shared/street.mjs';

const [name = 'street', output = `${name}.png`, scaleText = '2'] = process.argv.slice(2);
const folder = new URL(`../shared/${name}/`, import.meta.url);
const hours = name === 'library' ? [7, 12, 17.5, 23] : [12, 18, 22];
const scale = Number(scaleText);
if (!(name === 'street' || existsSync(folder)) || !(scale > 0))
  throw new Error('Usage: render.mjs [street or a folder in examples/shared] [output.png] [scale]');

const require = createRequire(import.meta.url);
const ck = await require('canvaskit-wasm')({
  wasmBinary: readFileSync(require.resolve('canvaskit-wasm/bin/canvaskit.wasm')),
});

/** The street is drawn in code, so its images start as raw pixels. */
function drawn() {
  const images = {};
  for (const [key, { width, height, data }] of Object.entries(createImages()))
    images[key] = ck.MakeImage(
      {
        width,
        height,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      },
      data,
      width * 4,
    );
  return { text: JSON.stringify(createScene()), images };
}

/** The others are a scene.json next to one PNG per image name. */
function painted() {
  const images = {};
  for (const file of readdirSync(folder))
    if (file.endsWith('.png'))
      images[file.slice(0, -'.png'.length)] = ck.MakeImageFromEncoded(readFileSync(new URL(file, folder)));
  return { text: readFileSync(new URL('scene.json', folder), 'utf8'), images };
}

const { text, images } = name === 'street' ? drawn() : painted();
// parseScene checks the JSON and names the exact bad field.
const scene = parseScene(text);
const width = Math.round(scene.size.width * scale);
const height = Math.round(scene.size.height * scale);

const surface = ck.MakeSurface(width * hours.length, height);
hours.forEach((hour, column) => {
  const frame = resolveFrame(scene, 400, { hour });
  const image = renderCanvasKitFrame(ck, frame, images, { displayScale: scale, post: scene.post });
  surface.getCanvas().drawImage(image, column * width, 0);
  image.delete(); // the caller owns every returned image
});
surface.flush();

const sheet = surface.makeImageSnapshot();
writeFileSync(output, sheet.encodeToBytes());
console.log(`Wrote ${output} (${sheet.width()}x${sheet.height()})`);

sheet.delete();
surface.delete();
for (const image of Object.values(images)) image.delete();
