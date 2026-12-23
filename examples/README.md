# Examples

The example for Godot is a project of its own in [`godot/`](../godot/README.md). It has the same scenes, and its street adds clouds and a height image.

Three scenes live in [`shared/`](shared):

| Scene        | Shows                                                                                              | Files                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Library      | Sun and moon through a broken roof and a side window, dust, a hero who casts a shadow in the light | One painting and a light mask                                           |
| Night market | Lanterns that sway and carry their light with them, windows that light up at dusk                  | Painted layers for day, dusk and night                                  |
| Street       | A lamp, a tree with sun through its leaves                                                         | None: [`shared/street.mjs`](shared/street.mjs) draws everything in code |

The street is a good first file to read. Its code and art are both MIT. The paintings of the other two have [their own terms](shared/ART-LICENSE.md).

Build the package first, from the repository root:

```sh
npm install
npm run build
```

**web-basic** is a React page with all three scenes and a slider for the hour and a switch for the lighting. Its `vite.config.js` has the settings React Native Skia needs outside Metro.

```sh
cd examples/web-basic
npm install
npm run dev
```

Every folder in `shared/` with a `scene.json` and its PNGs gets a button there, so this is also the quickest way to see your own scene. The [tutorial](../docs/tutorial.md) builds one from nothing.

**headless-render** writes one scene from `shared/` at several hours to a PNG. It runs in Node without a browser. The painted scenes take a minute or two, because this renderer uses the CPU.

```sh
npm run example
npm run example -- library
npm run example -- market market.png 1
npm run example -- my-scene
```
