# Using Heavenloom with a game engine

Heavenloom itself is JavaScript and draws into a canvas, so it fits engines that run JavaScript and can use that canvas as a texture. For Godot there is a separate version written in its own language.

| Engine                                               | How                                                                                                                                      |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| React Native, Expo, React on the web                 | Directly, with `HeavenloomCanvas`. See the [tutorial](tutorial.md)                                                                       |
| Phaser                                               | Live, as a texture. Tried with Phaser 3.90, see below                                                                                    |
| PixiJS and engines built on it, such as RPG Maker MZ | The same idea should work, because they also run JavaScript and accept a canvas as a texture. Not tried yet                              |
| Godot 4                                              | Live, with an experimental addon. See [Heavenloom for Godot](../godot/README.md)                                                         |
| Unity, GameMaker                                     | Not live. There is no plugin, and the shaders would have to be ported. You can render pictures ahead of time and use them as backgrounds |

## Phaser

Phaser runs the game: input, physics, enemies, score. Heavenloom draws the lit scene, including the characters that should receive light and cast shadows. Phaser shows the result as one image and draws its own things on top.

Give Heavenloom a canvas off the screen:

```tsx
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { HeavenloomCanvas } from 'heavenloom/skia';

const host = document.createElement('div');
host.style.cssText = 'position:fixed; left:-9999px; top:0; width:536px; height:720px';
document.body.append(host);
const root = createRoot(host);

function drawScene(scene: Scene, timeMs: number, hour: number) {
  // flushSync finishes the drawing before Phaser copies it.
  flushSync(() =>
    root.render(
      <HeavenloomCanvas scene={scene} images={images} timeMs={timeMs} hour={hour} width={536} height={720} />,
    ),
  );
}

drawScene(market, 0, 22);
const canvas = host.querySelector('canvas')!;
```

Then use that canvas in a Phaser scene:

```ts
create() {
  this.lit = this.textures.create('lit', canvas, canvas.width, canvas.height);
  this.lit.add('__BASE', 0, 0, 0, canvas.width, canvas.height);
  this.add.image(0, 0, 'lit').setOrigin(0).setDisplaySize(536, 720);

  // An invisible body moves; Heavenloom draws the hero where it is.
  this.hero = this.add.rectangle(184, 600, 20, 40, 0, 0);
  this.physics.add.existing(this.hero);
}

update(time: number) {
  const x = Math.round(this.hero.x / 2); // two screen pixels per scene pixel
  const instances = market.instances.map((item) => (item.id === 'hero' ? { ...item, x } : item));
  drawScene({ ...market, instances }, time, 22);
  this.lit.source[0].update(); // copy the new frame to Phaser
}
```

`textures.create` matters here. `textures.addCanvas` expects a 2D canvas, and this one uses WebGL.

Load CanvasKit before importing this code, and copy the settings in [`examples/web-basic/vite.config.js`](../examples/web-basic/vite.config.js) if you use Vite.

## Pictures made ahead of time

[`examples/headless-render`](../examples/headless-render/render.mjs) turns a scene into PNG files, one for each hour you need. Any engine can show those. The light on the background is then fixed: characters your engine draws on top will not receive it or cast shadows, so use the engine's own 2D lights for them.
