# Tutorial: light your first scene

You will put a few flat pictures on the screen, turn the day into night, hang a lantern that lights the street and make a character cast a shadow. You only write JSON until the last step.

| You start with                                    | You end with                                                   |
| ------------------------------------------------- | -------------------------------------------------------------- |
| ![The market, evenly lit](images/tutorial-1.webp) | ![The market lit by a swaying lantern](images/tutorial-6.webp) |

You need [Node.js](https://nodejs.org) 22.18 or newer and a browser.

## Set up

Build the package and start the examples page:

```sh
git clone https://github.com/kendr1cklma0/heavenloom.git
cd heavenloom
npm install
npm run build
cd examples/web-basic
npm install
npm run dev
```

Open the address it prints. Every folder in `examples/shared` that has a `scene.json` gets a button on this page.

Now make the folder `examples/shared/my-scene` and copy these files into it from `examples/shared/market`:

`sky-night.png` `ground.png` `stalls-night.png` `hero.png` `lantern.png` `lantern-glow.png`

## 1. Put the art on the screen

Create `examples/shared/my-scene/scene.json`:

```json
{
  "heavenloom": 1,
  "id": "my-scene",
  "size": { "width": 268, "height": 360 },
  "hour": 22,
  "ambient": {
    "day": { "color": "#ffffff", "intensity": 1 },
    "night": { "color": "#ffffff", "intensity": 1 }
  },
  "assets": {
    "sky": {
      "sourceSize": { "width": 268, "height": 360 },
      "pivot": { "x": 0, "y": 0 },
      "frames": [
        {
          "image": "sky-night",
          "rect": { "x": 0, "y": 0, "width": 268, "height": 360 },
          "trim": { "x": 0, "y": 0 },
          "durationMs": 1000
        }
      ]
    },
    "ground": {
      "sourceSize": { "width": 268, "height": 360 },
      "pivot": { "x": 0, "y": 0 },
      "frames": [
        {
          "image": "ground",
          "rect": { "x": 0, "y": 0, "width": 268, "height": 360 },
          "trim": { "x": 0, "y": 0 },
          "durationMs": 1000
        }
      ]
    },
    "stalls": {
      "sourceSize": { "width": 268, "height": 360 },
      "pivot": { "x": 0, "y": 0 },
      "frames": [
        {
          "image": "stalls-night",
          "rect": { "x": 0, "y": 0, "width": 268, "height": 360 },
          "trim": { "x": 0, "y": 0 },
          "durationMs": 1000
        }
      ]
    },
    "hero": {
      "sourceSize": { "width": 64, "height": 96 },
      "pivot": { "x": 32, "y": 86 },
      "frames": [
        {
          "image": "hero",
          "rect": { "x": 0, "y": 0, "width": 64, "height": 96 },
          "trim": { "x": 0, "y": 0 },
          "durationMs": 1000
        }
      ]
    }
  },
  "instances": [
    { "id": "sky", "asset": "sky", "x": 0, "y": 0, "z": 0, "lit": false, "castShadow": false },
    { "id": "ground", "asset": "ground", "x": 0, "y": 0, "z": 1, "castShadow": false },
    { "id": "stalls", "asset": "stalls", "x": 0, "y": 0, "z": 2, "castShadow": false },
    { "id": "hero", "asset": "hero", "x": 92, "y": 338, "z": 3 }
  ],
  "lights": []
}
```

The page reloads when you save. Press the `my-scene` button.

<img src="images/tutorial-1.webp" width="268" alt="The market, evenly lit" />

- An **asset** describes a picture: its size, which part of the PNG to use, and its **pivot**. The hero's pivot is between his feet.
- An **instance** puts an asset in the scene. `x` and `y` say where its pivot goes, and a higher `z` is closer to the viewer.
- `image` is the file name without `.png`.
- `lit: false` on the sky keeps its painted colors whatever the light does.

If something is wrong in the file, the page names the field instead of showing the scene.

## 2. Turn the lights off

`ambient` is the light that is everywhere. Replace it with a slightly cool day and a dark blue night:

```json
"ambient": {
  "day": { "color": "#f2f5ff", "intensity": 0.8 },
  "night": { "color": "#8c9fce", "intensity": 0.4 }
}
```

<img src="images/tutorial-2.webp" width="268" alt="The market in the dark" />

It looks too dark, and it should. The next step puts light back where a lamp would.

## 3. Hang a lantern

Add this to `assets`:

```json
"lantern": {
  "sourceSize": { "width": 48, "height": 64 },
  "pivot": { "x": 24, "y": 8 },
  "frames": [
    {
      "image": "lantern",
      "emissiveImage": "lantern-glow",
      "rect": { "x": 0, "y": 0, "width": 48, "height": 64 },
      "trim": { "x": 0, "y": 0 },
      "durationMs": 170,
      "anchors": { "flame": { "x": 24.5, "y": 29.5 } }
    }
  ]
}
```

This to `instances`:

```json
{ "id": "lantern", "asset": "lantern", "x": 124, "y": 203, "z": 4, "castShadow": false }
```

And this to `lights`:

```json
{
  "id": "lantern-light",
  "type": "point",
  "instance": "lantern",
  "anchor": "flame",
  "color": "#ffb060",
  "intensity": 2,
  "radius": 190,
  "softness": 0.5,
  "flicker": 0.12
}
```

<img src="images/tutorial-3.webp" width="268" alt="A lantern lights the stalls" />

- An **anchor** is a named pixel of the picture. The light sits on it, so it follows the lantern wherever the lantern goes.
- `emissiveImage` is a second picture of the same size, white where the art shines by itself. It keeps the paper bright although the scene is dark.

## 4. Cast a shadow

Add `"shadows": true` to the lantern light, and add this next to `lights`:

```json
"post": { "shadowStrength": 1, "shadowSoftness": 0.2, "rim": 0.9 }
```

<img src="images/tutorial-4.webp" width="268" alt="The hero casts a shadow toward the viewer" />

The shadow starts at the hero's pivot, which is why the pivot belongs at the feet. Everything casts a shadow unless its instance says `castShadow: false`, as the walls and the ground do here.

## 5. Light his face

The lantern hangs behind the hero, so it only catches his edges. Add a second light on the same anchor. `side: "front"` puts it on the viewer's side, and `affects` keeps it off everything else:

```json
{
  "id": "hero-fill",
  "type": "point",
  "instance": "lantern",
  "anchor": "flame",
  "color": "#ffae6a",
  "intensity": 0.9,
  "radius": 240,
  "softness": 0.45,
  "side": "front",
  "affects": ["hero"]
}
```

<img src="images/tutorial-5.webp" width="268" alt="Warm light on the hero" />

## 6. Let it sway

`lantern.png` holds eight drawings side by side, each 48 pixels wide. Replace the lantern's `frames` with all eight. The anchor moves with the flame, so the light sways too:

<!-- prettier-ignore -->
```json
"frames": [
  { "image": "lantern", "emissiveImage": "lantern-glow", "rect": { "x": 0, "y": 0, "width": 48, "height": 64 }, "trim": { "x": 0, "y": 0 }, "durationMs": 170, "anchors": { "flame": { "x": 24.5, "y": 29.5 } } },
  { "image": "lantern", "emissiveImage": "lantern-glow", "rect": { "x": 48, "y": 0, "width": 48, "height": 64 }, "trim": { "x": 0, "y": 0 }, "durationMs": 170, "anchors": { "flame": { "x": 23.5, "y": 29.5 } } },
  { "image": "lantern", "emissiveImage": "lantern-glow", "rect": { "x": 96, "y": 0, "width": 48, "height": 64 }, "trim": { "x": 0, "y": 0 }, "durationMs": 170, "anchors": { "flame": { "x": 22.5, "y": 29.5 } } },
  { "image": "lantern", "emissiveImage": "lantern-glow", "rect": { "x": 144, "y": 0, "width": 48, "height": 64 }, "trim": { "x": 0, "y": 0 }, "durationMs": 170, "anchors": { "flame": { "x": 23.5, "y": 29.5 } } },
  { "image": "lantern", "emissiveImage": "lantern-glow", "rect": { "x": 192, "y": 0, "width": 48, "height": 64 }, "trim": { "x": 0, "y": 0 }, "durationMs": 170, "anchors": { "flame": { "x": 24.5, "y": 29.5 } } },
  { "image": "lantern", "emissiveImage": "lantern-glow", "rect": { "x": 240, "y": 0, "width": 48, "height": 64 }, "trim": { "x": 0, "y": 0 }, "durationMs": 170, "anchors": { "flame": { "x": 25.5, "y": 29.5 } } },
  { "image": "lantern", "emissiveImage": "lantern-glow", "rect": { "x": 288, "y": 0, "width": 48, "height": 64 }, "trim": { "x": 0, "y": 0 }, "durationMs": 170, "anchors": { "flame": { "x": 26.5, "y": 29.5 } } },
  { "image": "lantern", "emissiveImage": "lantern-glow", "rect": { "x": 336, "y": 0, "width": 48, "height": 64 }, "trim": { "x": 0, "y": 0 }, "durationMs": 170, "anchors": { "flame": { "x": 25.5, "y": 29.5 } } }
]
```

![The finished scene, with the lantern swaying](images/tutorial-6.webp)

To hang more lanterns, add more instances of the same asset and a light for each. Give every instance a different `offsetMs`, so they do not swing in step.

## 7. Follow the clock

So far the scene only knows the night. Copy three more files from `examples/shared/market`: `sky-day.png`, `sky-dusk.png` and `stalls-day.png`. Add them to `assets`:

<!-- prettier-ignore -->
```json
"sky-day": { "sourceSize": { "width": 268, "height": 360 }, "pivot": { "x": 0, "y": 0 }, "frames": [{ "image": "sky-day", "rect": { "x": 0, "y": 0, "width": 268, "height": 360 }, "trim": { "x": 0, "y": 0 }, "durationMs": 1000 }] },
"sky-dusk": { "sourceSize": { "width": 268, "height": 360 }, "pivot": { "x": 0, "y": 0 }, "frames": [{ "image": "sky-dusk", "rect": { "x": 0, "y": 0, "width": 268, "height": 360 }, "trim": { "x": 0, "y": 0 }, "durationMs": 1000 }] },
"stalls-day": { "sourceSize": { "width": 268, "height": 360 }, "pivot": { "x": 0, "y": 0 }, "frames": [{ "image": "stalls-day", "rect": { "x": 0, "y": 0, "width": 268, "height": 360 }, "trim": { "x": 0, "y": 0 }, "durationMs": 1000 }] }
```

In `instances`, replace the `sky` and `stalls` lines with these five. `time` says when a layer is visible, and the layers fade into each other:

<!-- prettier-ignore -->
```json
{ "id": "sky-day", "asset": "sky-day", "x": 0, "y": 0, "z": 0, "time": "day", "lit": false, "castShadow": false },
{ "id": "sky-dusk", "asset": "sky-dusk", "x": 0, "y": 0, "z": 0, "time": "dusk", "lit": false, "castShadow": false },
{ "id": "sky", "asset": "sky", "x": 0, "y": 0, "z": 0, "time": "night", "lit": false, "castShadow": false },
{ "id": "stalls-day", "asset": "stalls-day", "x": 0, "y": 0, "z": 2, "castShadow": false },
{ "id": "stalls", "asset": "stalls", "x": 0, "y": 0, "z": 2, "time": "night", "castShadow": false }
```

Give `ambient` a third color for sunrise and sunset:

```json
"ambient": {
  "day": { "color": "#f2f5ff", "intensity": 0.8 },
  "dusk": { "color": "#f3c4a6", "intensity": 0.66 },
  "night": { "color": "#8c9fce", "intensity": 0.4 }
}
```

Add `"time": "night"` to both lantern lights, and add a sun to `lights`:

```json
{
  "id": "sun",
  "type": "directional",
  "cycle": "sun",
  "color": "#fff2d9",
  "intensity": 0.4,
  "angle": 270,
  "elevation": 48,
  "softness": 0.35,
  "shadows": true
}
```

![The same scene at 12:00, 18:00 and 22:00](images/tutorial-7.webp)

Drag the slider on the page. The sun crosses the sky, the hero's shadow turns with it, and the lantern takes over at night.

## 8. Put it in your game

In React Native, or in React on the web, the scene is one component:

```tsx
import { useEffect, useMemo, useState } from 'react';
import { useImage } from '@shopify/react-native-skia';
import { parseScene } from 'heavenloom';
import { HeavenloomCanvas } from 'heavenloom/skia';
import sceneJson from './my-scene/scene.json';

const market = parseScene(JSON.stringify(sceneJson));

function useClock() {
  const [timeMs, setTimeMs] = useState(0);
  useEffect(() => {
    let request = requestAnimationFrame(function tick(now) {
      setTimeMs(now);
      request = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(request);
  }, []);
  return timeMs;
}

export function Market({ heroX, hour }: { heroX: number; hour: number }) {
  const timeMs = useClock();
  const skyDay = useImage(require('./my-scene/sky-day.png'));
  const skyDusk = useImage(require('./my-scene/sky-dusk.png'));
  const skyNight = useImage(require('./my-scene/sky-night.png'));
  const ground = useImage(require('./my-scene/ground.png'));
  const stallsDay = useImage(require('./my-scene/stalls-day.png'));
  const stallsNight = useImage(require('./my-scene/stalls-night.png'));
  const hero = useImage(require('./my-scene/hero.png'));
  const lantern = useImage(require('./my-scene/lantern.png'));
  const glow = useImage(require('./my-scene/lantern-glow.png'));

  const images = useMemo(() => {
    if (!skyDay || !skyDusk || !skyNight || !ground || !stallsDay || !stallsNight) return null;
    if (!hero || !lantern || !glow) return null;
    return {
      'sky-day': skyDay,
      'sky-dusk': skyDusk,
      'sky-night': skyNight,
      ground,
      'stalls-day': stallsDay,
      'stalls-night': stallsNight,
      hero,
      lantern,
      'lantern-glow': glow,
    };
  }, [skyDay, skyDusk, skyNight, ground, stallsDay, stallsNight, hero, lantern, glow]);

  // A scene is plain data. To move something, make a new scene with a new position.
  const scene = useMemo(
    () => ({
      ...market,
      instances: market.instances.map((item) => (item.id === 'hero' ? { ...item, x: heroX } : item)),
    }),
    [heroX],
  );

  if (!images) return null;
  return (
    <HeavenloomCanvas scene={scene} images={images} timeMs={timeMs} hour={hour} width={536} height={720} />
  );
}
```

Your game decides where the hero stands and what time it is. The light, the shadow and the fade between day and night follow.

On the web, load CanvasKit before this file is imported. [`examples/web-basic/src/main.tsx`](../examples/web-basic/src/main.tsx) shows how.

## Use your own art

Keep the scene file and swap the PNGs one at a time:

1. Set `size` to the size of your background, and change `sourceSize` and `rect` to match each picture.
2. Put each character's `pivot` between its feet.
3. Put an anchor on every lamp, window or fire that should give light. Pixel `(10, 20)` has its center at `(10.5, 20.5)`.
4. Paint in neutral daylight. A glow that is already in the picture will fight the one drawn at runtime.

The pictures in this tutorial are only for running the examples, see [their terms](../examples/shared/ART-LICENSE.md).

## When something looks wrong

| You see                            | Try                                                                                                             |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A message instead of the scene     | It names the field to fix, for example a missing image or an unknown asset                                      |
| No light from a lamp               | The anchor name must be the same in the light and in the current frame, and `time` must include this hour       |
| The lamp lights things but is dark | Give its frame an `emissiveImage`                                                                               |
| No shadow                          | `"shadows": true` on the light, and `castShadow` not `false` on the character. Four lights at most cast shadows |
| The shadow starts beside the feet  | Move the asset's `pivot`                                                                                        |
| A layer disappears at sunrise      | Something must be drawn for `day`, `dusk` and `night`. A layer without `time` is always there                   |

## Where to go next

- **Light through a window or a broken roof:** open [`examples/shared/library`](../examples/shared/library), which adds window and roof lights and a light mask to one flat painting.
- **Clouds and sun through leaves:** read [`examples/shared/street.mjs`](../examples/shared/street.mjs).
- **Ready settings** for candles, campfires, moonlight and more are in `LIGHT_PRESETS`.
- **Every field** is in the [scene format](scene-format.md).
