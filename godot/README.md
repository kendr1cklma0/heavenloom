# Heavenloom for Godot

Opens a Heavenloom `scene.json` in Godot 4 and lights it live. The light is computed in Godot's own shaders, without JavaScript.

![A ruined library in Godot, from early morning to midnight](../docs/images/godot.webp)

> **Experimental.** Tested with Godot 4.8 on Windows, with the Forward+ and Compatibility renderers. Older versions, phones and web exports are not tested yet.

## Try it

Open this folder in Godot and press F5. The left and right arrows walk, the up arrow jumps, the slider sets the hour and the button switches the scene.

## Add it to your game

1. Copy `addons/heavenloom` into the `addons` folder of your project. There is no plugin to enable.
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

Day, dusk and night, point lights with flicker and every light shape, sun and moon, cast shadows, rim light, light through roofs and windows with haze and dust, bounce from the floor, painted light masks and color grading.

The two example scenes were compared with the original renderer pixel by pixel at several hours of the day. The night market differs by at most 2 of 255 color steps. In the library, dust motes sit in other places and the patches of sun have a slightly different grain, because both come from a pattern that every graphics card computes a little differently.

## Not there yet

- Cloud shadows and light through leaves (`clouds`, `canopy`).
- The height image (`relief`).
- Where the shadows of two characters from the same light overlap, the overlap is a little darker than in the original.

A scene that uses one of the first two still opens. Godot then prints a warning that names what is missing.

## Speed

Both scenes run at more than 600 frames per second in a 536 × 720 window on a GeForce GTX 1080 Ti. The script takes 0.5 to 0.7 ms of each frame. `tools/speed.tscn` measures it on your computer.

## License

The addon is [MIT](addons/heavenloom/LICENSE). The paintings in `scenes` are not; see [their terms](scenes/ART-LICENSE.md).
