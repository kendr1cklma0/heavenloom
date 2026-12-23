import { AlphaType, ColorType, Skia, type SkImage } from '@shopify/react-native-skia';
import { parseScene, type Scene } from 'heavenloom';
import { createImages, createScene } from '../../shared/street.mjs';

export interface Example {
  scene: Scene;
  /** The same art with every light removed, to compare. */
  unlit: Scene;
  images: Record<string, SkImage>;
  /** Screen pixels per scene pixel. */
  zoom: number;
}

function withoutLighting(scene: Scene): Scene {
  const white = { color: '#ffffff', intensity: 1 };
  const { lightMask, ...rest } = scene;
  return {
    ...rest,
    lights: [],
    ambient: { day: white, night: white },
    post: { halo: 0, vignette: 0, exposure: 1 },
  };
}

// Every folder in shared/ with a scene.json gets a button, so a new folder is
// all it takes to see your own scene. Saving a file reloads the page.
const texts = import.meta.glob<string>('../../shared/*/scene.json', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const files = import.meta.glob<string>('../../shared/*/*.png', {
  query: '?url',
  import: 'default',
  eager: true,
});

/** A painted scene: scene.json next to one PNG per image name. */
async function painted(folder: string, text: string): Promise<Example> {
  const scene = parseScene(text);
  const images: Record<string, SkImage> = {};
  const prefix = `../../shared/${folder}/`;
  await Promise.all(
    Object.entries(files)
      .filter(([path]) => path.startsWith(prefix))
      .map(async ([path, url]) => {
        const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
        images[path.slice(prefix.length, -'.png'.length)] = Skia.Image.MakeImageFromEncoded(
          Skia.Data.fromBytes(bytes),
        )!;
      }),
  );
  for (const asset of Object.values(scene.assets))
    for (const { image, emissiveImage = image } of asset.frames)
      for (const key of [image, emissiveImage])
        if (!images[key]) throw new Error(`There is no ${key}.png next to scene.json.`);
  return { scene, unlit: withoutLighting(scene), images, zoom: 2 };
}

/** The street has no files: its art is drawn in code. */
function drawn(): Example {
  const images: Record<string, SkImage> = {};
  for (const [key, { width, height, data }] of Object.entries(createImages())) {
    images[key] = Skia.Image.MakeImage(
      { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul },
      Skia.Data.fromBytes(data),
      width * 4,
    )!;
  }
  const scene = parseScene(JSON.stringify(createScene()));
  return { scene, unlit: withoutLighting(scene), images, zoom: 3 };
}

export const EXAMPLES: Record<string, () => Promise<Example>> = {
  ...Object.fromEntries(
    Object.entries(texts).map(([path, text]) => {
      const folder = path.split('/').at(-2)!;
      return [folder, () => painted(folder, text)];
    }),
  ),
  street: async () => drawn(),
};
