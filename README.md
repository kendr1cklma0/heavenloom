# Heavenloom

Lighting for 2D pixel art scenes. You bring the art; Heavenloom adds the time of day, lamps, shadows, sun shafts, drifting clouds and light falling through leaves. A scene is plain JSON and renders the same on iOS, on the web and headlessly in Node.

| Without Heavenloom                                              | Heavenloom at 12:00                                                               | Heavenloom at 23:00                                                                              |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| ![A ruined library, evenly lit](docs/images/library-before.png) | ![Sun falls through the broken roof onto the floor](docs/images/library-noon.png) | ![Moonlight comes in from the window and the hero casts a shadow](docs/images/library-night.png) |

_The same painting and the same hero in all three. The beams, the dust, the light on the floor and the shadow are drawn at runtime._

| Without Heavenloom                                                | Heavenloom at 22:00                                                                |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| ![A night market without lighting](docs/images/market-before.png) | ![The market glows and the light sways with the lanterns](docs/images/market.webp) |

_The lanterns sway in both versions. With Heavenloom, their light moves with them._

**New here? [Light your first scene](docs/tutorial.md)**, step by step with a picture for each step.

**Making a game in Godot?** An experimental [addon](godot/README.md) opens the same scenes there.

Both scenes run in the browser, with a slider for the hour and a switch that turns the lighting off: see [`examples`](examples).

> **Alpha.** The scene format is versioned and old scenes are tested to keep their pixels, but function names may still change before 1.0.

## What it does

- Point lights with flicker, attached to a named pixel of a sprite, so a lamp keeps its light when it moves, animates or flips.
- Sun and moon that cross the sky with the hour, with a smooth dawn and dusk.
- Cast shadows on the ground, and a rim of light on the side facing the source.
- Light through roof gaps and windows, with haze, dust and a soft bounce from the floor.
- An optional height image, so eaves, trees and buildings in a flat painting throw shadows that turn with the hour.
- Cloud shadows, and patches of sun under trees that sway and shimmer.
- Painted layers that crossfade between day, dusk and night.
- Crisp pixels: art is sampled at its own resolution while light stays smooth at any zoom.

![The library at 07:00, 12:00, 17:30 and 23:00](docs/images/library.png)

_The library at 07:00, 12:00, 17:30 and 23:00._

## Install

Heavenloom is not on npm yet, so build the package from source:

```sh
git clone https://github.com/kendr1cklma0/heavenloom.git
cd heavenloom
npm install
npm pack
```

Then add the file it writes to your project:

```sh
npm install ../heavenloom/heavenloom-0.1.0.tgz @shopify/react-native-skia
```

| You want to                    | Import                 | Also install                                                                     |
| ------------------------------ | ---------------------- | -------------------------------------------------------------------------------- |
| Load, check and resolve scenes | `heavenloom`           | nothing                                                                          |
| Draw in React Native or Expo   | `heavenloom/skia`      | `@shopify/react-native-skia`, `react-native-reanimated`, `react-native-worklets` |
| Draw on the web                | `heavenloom/skia`      | `@shopify/react-native-skia`, `react-native-web`                                 |
| Render images in Node          | `heavenloom/canvaskit` | `canvaskit-wasm`                                                                 |

npm adds React and React Native Skia by itself because they are peer dependencies. If you only use the core or the Node renderer, `--legacy-peer-deps` skips them.

## Draw a scene

```tsx
import { useMemo } from 'react';
import { useImage } from '@shopify/react-native-skia';
import { parseScene } from 'heavenloom';
import { HeavenloomCanvas } from 'heavenloom/skia';
import sceneJson from './street.scene.json';

const scene = parseScene(JSON.stringify(sceneJson)); // throws an error naming the bad field

export function Street({ timeMs, hour }: { timeMs: number; hour: number }) {
  const street = useImage(require('./street.png'));
  const lamp = useImage(require('./lamp.png'));
  const images = useMemo(() => (street && lamp ? { street, lamp } : null), [street, lamp]);
  if (!images) return null;
  return (
    <HeavenloomCanvas scene={scene} images={images} timeMs={timeMs} hour={hour} width={768} height={432} />
  );
}
```

The keys of `images` are the names your scene uses. Keep `scene` and `images` stable between renders, because the renderer caches by identity. Drive `timeMs` from your game clock.

On the web, load CanvasKit before importing anything that uses Skia. [`examples/web-basic`](examples/web-basic) shows a complete Vite setup.

## A small scene

```json
{
  "heavenloom": 1,
  "id": "street",
  "size": { "width": 256, "height": 144 },
  "hour": 21,
  "ambient": {
    "day": { "color": "#ffffff", "intensity": 0.75 },
    "night": { "color": "#8199d6", "intensity": 0.4 }
  },
  "assets": {
    "street": {
      "sourceSize": { "width": 256, "height": 144 },
      "pivot": { "x": 0, "y": 0 },
      "frames": [
        {
          "image": "street",
          "rect": { "x": 0, "y": 0, "width": 256, "height": 144 },
          "trim": { "x": 0, "y": 0 },
          "durationMs": 1000,
          "anchors": { "lamp": { "x": 124, "y": 59 } }
        }
      ]
    }
  },
  "instances": [{ "id": "street", "asset": "street", "x": 0, "y": 0, "castShadow": false }],
  "lights": [
    {
      "id": "lamp",
      "type": "point",
      "instance": "street",
      "anchor": "lamp",
      "color": "#ffb25c",
      "intensity": 1.2,
      "radius": 96,
      "softness": 0.55,
      "flicker": 0.12
    }
  ]
}
```

Every field is described in [docs/scene-format.md](docs/scene-format.md). `LIGHT_PRESETS` has ready settings for a lantern, a candle, a campfire, moonlight and others.

## Render without a screen

```js
import { parseScene, resolveFrame } from 'heavenloom';
import { renderCanvasKitFrame } from 'heavenloom/canvaskit';

const frame = resolveFrame(scene, 0, { hour: 21 });
const image = renderCanvasKitFrame(ck, frame, images, { displayScale: 2, post: scene.post });
writeFileSync('street.png', image.encodeToBytes());
image.delete();
```

This runs on the CPU, which suits tests, thumbnails and previews. It is too slow for live playback. The full script is [`examples/headless-render/render.mjs`](examples/headless-render/render.mjs).

## Bring your own art

The package contains no artwork and does not care where yours comes from: Aseprite, a scan of a painting, a generator, a sprite sheet you already ship. It needs PNGs and a scene file.

- **Split the scene by depth.** Sky, far scenery, ground and characters on separate transparent layers give the best light, because each light can choose which layers it touches.
- **One flat picture works too.** Paint a light mask to darken corners or to mark where the sun reaches.
- **Leave the light out of the art.** Paint in neutral daylight. Glows and long shadows already in the picture will fight the ones drawn at runtime.
- **Give characters a foot line.** The pivot at the feet is where their shadow starts.
- **Mark what glows.** An optional second image, white where the art shines by itself, keeps lamps bright at night.

No normal maps are needed.

## Limits

Heavenloom lights one framed scene, such as a room, a street, a battle backdrop or a title screen. It is not a game engine, but it can work next to one: see [Phaser, Godot, Unity and others](docs/game-engines.md).

- Fixed frame: no camera and no scrolling map.
- Side view. There is no top-down mode, and water does not reflect the scene.
- 16 lights per scene, 4 of them casting shadows, and up to 2 suns or moons with clouds or leaves.
- 255 visible sprites and layers per scene.
- Sizes are in pixels and sprites scale by whole numbers.

| Platform | Status                                                                   |
| -------- | ------------------------------------------------------------------------ |
| Web      | Works, needs WebGL                                                       |
| iOS      | Works with React Native Skia and Reanimated 4                            |
| Android  | Not tested                                                               |
| Node     | Works, CPU rendering                                                     |
| Godot 4  | Experimental, see [known differences](godot/README.md#known-differences) |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The code is [MIT](LICENSE). The paintings in the library and market examples are not; see [their terms](examples/shared/ART-LICENSE.md).
