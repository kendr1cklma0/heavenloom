# Heavenloom for Godot

Opens a Heavenloom `scene.json` in Godot 4 and lights it live. The light is computed in Godot's own shaders, without JavaScript.

![A ruined library in Godot, from early morning to midnight](../docs/images/godot.webp)

> **Experimental.** Tested with Godot 4.8 on Windows, with the Forward+ and Compatibility renderers. Older versions, phones and web exports are not tested yet.

## Try it

Open this folder in Godot and press F5. The left and right arrows walk, the up arrow jumps, the slider sets the hour and the button switches the scene.

## Add it to your game

1. Copy `addons/heavenloom` into the `addons` folder of your project. There is no plugin to enable. `addons/heavenloom/example/example.tscn` shows a small scene.
2. Copy a scene folder into your project: a `scene.json` with its PNGs next to it. The [tutorial](../docs/tutorial.md) makes one step by step.
3. Add a **HeavenloomScene** node and choose the `scene.json` as its **Scene File**. The lit scene shows up in the editor right away.
4. Scale the node to zoom. One unit is one pixel of the art.

Nodes you add as children use the same coordinates and are drawn on top, without lighting. Characters that should receive light and cast shadows belong in `scene.json`, as an asset and an instance. Godot moves them:

```gdscript
@onready var stage: HeavenloomScene = $Stage
@onready var body: CharacterBody2D = $Stage/Body

func _physics_process(_delta: float) -> void:
	body.move_and_slide()
	# The last value is the floor below, so the shadow stays there during a jump.
	stage.place("hero", body.position.round(), facing_left, floor_y)
	stage.play("hero", "hero-walk" if body.velocity.x != 0.0 else "hero-idle")
```

| Member                                    | What it does                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| `scene_file`                              | The scene to show. Set it from code to change scenes                     |
| `hour`                                    | Hour of the day, 0 to 24. Below 0 uses the hour in the file              |
| `playing`, `time_ms`                      | Stop the clock, or set it yourself                                       |
| `place(id, position, flip, floor_y)`      | Moves an instance. `flip` and `floor_y` are optional                     |
| `play(id, asset)`                         | Switches an instance to another asset of the scene, from its first frame |
| `instance_position(id)`, `current_hour()` | Read what is in use                                                      |

When you export your game, keep the export mode on **Export all resources in the project**. The PNGs are loaded by name, so the other modes do not find them.

## What works

Everything in the [scene format](../docs/scene-format.md):

- Day, dusk and night, sun and moon, and point lights with flicker and every light shape.
- Cast shadows, rim light, painted light masks and color grading.
- Light through roofs and windows, with haze, dust and bounce from the floor.
- Cloud shadows (`clouds`) and sunlight through leaves (`canopy`).
- Paintings with a height image (`relief`), whose eaves and trees throw shadows that turn with the hour.

![A street corner from morning to night, with sun through the leaves and drifting clouds](../docs/images/godot-street.webp)

_The street in `addons/heavenloom/example` uses clouds, leaves and a height image. Its art is MIT, so you can copy it._

## Known differences

More than 50 pictures were compared with the original renderer pixel by pixel. Nearly all pixels are within 2 of 255 color steps. These are the exceptions:

- Dust, the grain in a patch of sun, and the streaks in the air that come from a height image form a slightly different pattern. Every graphics card computes them a little differently.
- Where the shadows of two characters from the same light overlap, the overlap is a little darker.

## Speed

All three scenes run at more than 600 frames per second in a 1280 × 720 window on a GeForce GTX 1080 Ti. The script takes 0.5 to 0.7 ms of each frame. `tools/speed.tscn` measures it on your computer.

## License

The addon and its example are [MIT](addons/heavenloom/LICENSE). The paintings in `scenes` are not; see [their terms](scenes/ART-LICENSE.md).
