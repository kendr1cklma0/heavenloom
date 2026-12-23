import { AlphaType, ColorType, Skia, type SkImage } from '@shopify/react-native-skia';
import { parseScene, type Scene } from 'heavenloom';
import library from '../../shared/library/scene.json?raw';
import market from '../../shared/market/scene.json?raw';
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

const files = import.meta.glob<string>('../../shared/*/*.png', {
  query: '?url',
  import: 'default',
  eager: true,
});

/** A painted scene: scene.json next to one PNG per image name. */
async function painted(folder: string, text: string): Promise<Example> {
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
  const scene = parseScene(text);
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
  Library: () => painted('library', library),
  'Night market': () => painted('market', market),
  Street: async () => drawn(),
};
