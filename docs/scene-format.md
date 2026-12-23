# Heavenloom scene data, version 1

Painted outdoor layers can set instance `time` to `always` (default), `day`,
`dusk`, or `night`. `skyWeights(hour)` returns weights summing to one, with
dusk reused at dawn: night until 04:30, dusk at 06:00, day from 07:30 to
16:30, dusk at 18:00, and night from 19:30. Smooth transitions use at most two
images and share the three-color ambient anchors and existing sun/moon windows.
Scheduled scenes opt into the shared sky light cycle; older scenes retain their
existing directional cycle. Zero-weight draws are omitted. Consecutive opaque
alternatives at the same rectangle crossfade linearly without a dark alpha dip.

Set instance `lit: false` for painted skies or other layers that must retain
their source colors. They bypass ambient, lights, shadows, exposure and grade,
and never cast shadows. Both Skia and CanvasKit share the same opacity/mask
implementation; opacity and lighting changes invalidate the scene buffers.

The core entry point imports no React, Skia, app or gameplay modules. The
`./skia` entry renders the same JSON on native and web. The host supplies
image keys as a texture registry; paths and image ownership belong to the host.
`HeavenloomCanvas.fit` defaults to `contain`; `fill` uses the exact supplied
width/height, including rounded host dimensions, by transforming display shader
coordinates. It retains nearest source-pixel sampling without scaling a bitmap.

## Coordinates and animation

- Scene units are pixels. `scene.size` specifies the rendering grid. UI zoom is
  separate from scene data.
- `sourceSize` is the original untrimmed sprite canvas. `pivot`, named anchors,
  and `trim` use this canvas, never atlas coordinates. `(0, 0)` is the top-left
  edge; the center of pixel `(x, y)` is `(x + .5, y + .5)`. A foot pivot may lie
  on the bottom edge at `y = sourceSize.height`.
- `frame.rect` selects the image region in an atlas. Its dimensions are also the
  dimensions of the trimmed image. `trim` places that crop back in source space.
- An instance's `x, y` places the asset pivot in the scene. `scale` is a positive
  integer. `flipX` mirrors around the pivot. Both drawing and anchors use exactly
  this transform, so trimming, mirroring and sprite placement cannot move a light
  away from its selected pixel.
- Frame durations are milliseconds. Intervals are `[start, end)`; exact boundaries
  select the next frame. Animations loop by default; `loop: false` holds the last
  frame. Negative animation time clamps to the first frame. `offsetMs` shifts the
  instance animation clock.
- Each frame carries its own named anchors; an absent or `enabled: false` anchor
  is absent for that frame. There is no implicit interpolation or carry-forward.
  Anchor `angle` is clockwise from +x, so mirroring maps it to `180 - angle`.
  `order` preserves optional front/back information for future attachments.

## Lighting

`lights[].instance` and `anchor` attach a light to a named source-space point.
The light disappears when its instance or current anchor is hidden. Color is
`#RRGGBB`; intensity is nonnegative; radius is positive and measured in scene
pixels (it does not inherit sprite scale); softness and flicker range from 0 to 1.
`affects` optionally lists receiving instance IDs. Omitted means every visible
instance. Flicker is deterministic from the light ID and supplied time.

Optional `time: "always" | "day" | "night"` schedules any light. Omitted means
always, preserving existing scenes. Day fades from 06:00 to 18:00, peaking at
noon; night follows the same sine curve from 18:00 to 06:00. Point/beam presets
save the appropriate schedule. Directional presets use their `cycle` instead.

Optional `frame.emissiveImage` selects a matching emission-mask atlas with the
same frame rectangles. This keeps self-lit pixels separate from lights that
illuminate neighboring objects. The host must supply its matching texture.

Ambient light interpolates RGB and intensity between explicit day and night
values. Day weight follows `max(0, sin((hour - 6) * pi / 12))`: night at 00:00,
day at noon. Runtime hour overrides wrap modulo 24; saved scene hours are 0–24
exclusive. Scene loading does not infer normal maps, occlusion or depth.

The renderer has scene buffers, an optional cached shadow pass, and display lighting. First, nearest-sampled sprites are composited into
scene-resolution albedo and mask images, preserving crops, trim, flips and z order.
The mask stores R = caster coverage, G = emission alpha,
B = owning instance index / 255, A = binary coverage (source alpha > 0). Albedo
retains actual composited alpha; the topmost nontransparent sprite owns the mask
even at translucent edges. Index 0 means empty; up to 255
visible instances can be represented and each light can target all 255 through
`affects`. Targets use 16-bit arithmetic words decoded with floor/mod in SkSL.

One shader then covers the whole scene at display resolution. It samples art at
`floor(p) + .5` while evaluating lighting at continuous `p`, so art stays crisp and
light falloff stays smooth. It supports 16 lights, gaussian halos over empty space,
an emissive floor and boost, and a soft highlight shoulder. Scene buffers are
reused until resolved draw geometry or textures change; light animation and hour
changes update display lighting; shadow visibility also updates when its inputs change. Web CanvasKit and native iOS use the same
pass layout and shaders; `src/canvaskit.ts` also exposes the headless renderer.

Optional `post: { vignette, halo, exposure }` is validated and exported with JSON.
`vignette` ranges from 0 to 1 (default 0); `halo` and `exposure` are nonnegative
multipliers (default 1). Old scenes need no new fields. White ambient at intensity
1 with no lights preserves source colors exactly when vignette is off and
exposure is 1, including bright colors above the highlight shoulder.

`post.nightExposure` optionally overrides the exposure during the night plateau.
It blends from `post.exposure` using the same smooth night weight as the sky and
ambient palette, including dusk/dawn at 19:00 and 05:00. Omission preserves every
existing pixel. It scales lit backdrop colors before the existing highlight
shoulder, retaining black and contrast; unlit painted skies bypass it. External
actor tinting is independent. An editor should
default it off and start it at the current exposure.

## Entry points

```ts
import { parseScene, stringifyScene, resolveFrame } from 'heavenloom';

const scene = parseScene(json); // throws a field-specific error on invalid data
const frame = resolveFrame(scene, elapsedMs, { hour: 21 });
const saved = stringifyScene(scene);
```

`validateScene(unknown)` validates a data boundary and returns typed `Scene`
(`HeavenloomScene` is an alias). `resolveFrame` expects validated data and returns
stable z-ordered draw rectangles, transformed anchors, resolved lights and ambient
settings. No pixel analysis occurs in the playback path. Frames with equal z
retain their scene insertion order. JSON export retains the editable scene,
not an evaluated frame.

An editor may save optional `authoring.lightSources` alongside ordinary scene
data. Each record retains its review status, per-frame source-pixel observations,
confidence and the light/anchor it owns. Core validates and round-trips this
metadata; `resolveFrame` ignores it. Pending/rejected suggestions never create
runtime lights by themselves. Import-time `detectLightCandidates` and
`trackLightCandidate` consume source RGBA, not the lit scene or existing anchors.

## Light presets and effects

`LIGHT_PRESETS` provides 16 presets, saved as ordinary `SceneLight` data.
Optional `light.effect` stores its shape (`point`, `beam`, `foliage`, `water`,
`caustics`), angle, spread, aspect, speed, patternScale, pulse and drift.
Existing v1 scenes without effects retain their original round lights.

Angles run clockwise from +x, include the anchor angle, and reflect when flipped.
`radius`, `patternScale` and `drift` use scene pixels; UI zoom does not change them.
`affects` limits receiving layers, including water and foliage effects. Speed = 0
freezes procedural pulse, drift and patterns; anchors still follow sprite animation.

The shared shader creates directional beams, water reflection streaks and procedural
2D light patterns. Foliage patterns suggest a canopy without a tree occlusion mask;
water reflections do not reflect scene objects. To light only water or a wall,
place that region on its own layer and set `affects`. The shader supports 16 lights.


## Sun, moon, shadows and rim

A directional light has no instance, anchor or radius:

```json
{ "id": "sun", "type": "directional", "color": "#ffe5b4", "intensity": 1,
  "angle": 270, "elevation": 35, "softness": 0.5,
  "shafts": 0.15, "cycle": "sun", "shadows": true }
```

Angles point **toward the source**, clockwise from +x (270 is above).
Elevation is 0-90 degrees; the projection bounds the horizon to 0.5 degrees.
With `cycle: "sun"`, the authored angle/elevation are the noon reference:
06:00-18:00 follows an east-to-west arc, sine intensity and a warmer horizon.
`"moon"` follows the same arc from 18:00-06:00, peaking at midnight with a subtler warm horizon.
`"none"` (or omitted) preserves the authored direction, elevation and intensity.
Directional lights share the sixteen-light budget. Sunlight and Moonlight are
sky presets; the existing `moonlight` preset ID remains the point **Moon beam**.

Legacy `shafts` retain the original caster-gap formula, including `post.halo`.
To author visible shafts without caster silhouettes, a directional light may
opt into `shaftOpening`, using the same scene-sized RLE `shape`, receiving
`planes`, `kind`/`wall`, `haze`, `hazeDepth`, `bounce` and `dust` as an opening
light. Omission preserves existing rendering. Direction and color follow that
specific resolved source, and aperture radiance is `6 * intensity * shafts`.
An optional `shaftOpening.tint` overrides the atmospheric color alone; omitting
it inherits the source color and leaves existing appearance unchanged.
The aperture uses a separate resolved light slot only while the source is on;
it does not change the scene's sun/moon cycle or daytime rendering. Set
`skyTint: false` to preserve the painted sky. A good
starting point is three roof gaps, haze 1, no bounce and no sky repainting. The saved
shape can describe canopy holes, cloud gaps or cave/roof openings. Existing
opening lights retain their own projection and haze behavior.

All lights accept `shadows` (default false) and `side` (default back).
Front point lights raymarch toward their source and shadow the backdrop;
back point lights and directional lights flatten/shear each source silhouette
away from the light, fading from its feet. Each instance defaults to
`castShadow: true`; opt out backdrops explicitly. `groundY` is a contact line in
untrimmed source pixels, defaulting to the asset pivot y. Trim, atlas crops,
integer scale, mirroring, multiple contact lines and hidden silhouettes are
preserved. Receiver owner IDs prevent a caster shadowing itself.

`post.shadowStrength` (default .72), `post.shadowSoftness` (default .4) and
`post.rim` (default .5) are optional numbers in [0,1]. A back light gives a
caster .35 body illumination and a stronger thin rim facing the source; front
rims are weak. Lights without `type`, `shadows`, `side` or an explicit
rim keep the original flat calculation, tested against a frozen copy of that
shader. Point presets save `type: "point"` to opt into the body/rim model.

Scene buffers and shadow work run at scene resolution on GPU surfaces on
web/iOS. One retained 2W x 3H target holds four temporary grayscale
tiles plus a packed W x H visibility image. Ground projections are bounded
per-caster draws; raymarching runs only here, never at display resolution. A
separate caster mask preserves front occluders behind non-casting layers. The
packed texture carries four visibilities in premultiplied RGBA (RGB/A decodes
the first three), sampled linearly by display lighting. On native, scene buffers,
shadows and the final lighting picture are recorded on the Reanimated UI runtime,
using the same thread-local Metal context as the visible Skia view. The shadow
snapshot stays GPU-backed and is sampled directly; native performs no readback.
On web, `FrameView.web.tsx` owns one CanvasKit GrDirectContext for the visible
canvas, scene buffers and shadow targets. `canvasKitGpuApi.ts` allocates GPU
targets with CanvasKit's `MakeRenderTarget(context, imageInfo)`; snapshots are
sampled directly in that context. Playback does not rasterize pass 1, read pixels
or transfer textures between contexts. Stock RN Skia 2.14 `MakeOffscreen` creates
a separate web context, which is why the live view supplies this context bridge.
Web without a GPU context fails explicitly. The headless CanvasKit test/render adapter uses raster
surfaces with the exact same shaders; those timings are not GPU benchmarks.

The strongest four enabled, receiving shadow lights win, ranked by authored
intensity times cycle weight; ties use insertion order. Flicker never churns
this selection. Shafts use spare visibility channels without displacing shadow
lights, raymarching caster gaps in the cached pass. Hour, caster geometry/art,
contact lines, shadow-light geometry/selection and shadow post settings invalidate
the cache; zoom, rim, exposure and ordinary light flicker do not. Buffers and
textures are retired through recording leases.

## Cloud shadows and canopy dapples

Directional lights may opt into `clouds` and/or `canopy`. At most two authored
directional lights may carry either field (including disabled sources). Point
and opening lights reject these fields. They consume no additional light or
shadow slots. Omission retains all eight established programs, their hashes and
output bytes. Native Skia and CanvasKit use the same additional SkSL variants.

`clouds` creates broad moving shadows. `canopy` preserves the painting and adds
sunlight falling through leaves to selected near surfaces: soft, irregular
patches with loose specks around them. Receivers can combine instance IDs and
a painted region, including when one painting contains both near and far trees.

```json
{ "clouds": { "coverage": 0.5, "scale": 105, "speed": 4,
              "bands": 8, "strength": 0.55, "affects": ["ground", "actor"] },
  "canopy": { "openness": 0.6, "scale": 7, "floorY": 312,
              "affects": ["ground", "near-painting", "actor"] } }
```

| Field | Range and behavior |
| --- | --- |
| `clouds.coverage` | Required, 0–1; 0 is fully clear, 1 fully covered |
| `clouds.scale` | Required, positive scene pixels; size of the large cloud field |
| `clouds.speed` | Required, signed scene pixels/second; negative moves left, 0 freezes translation and morphing |
| `clouds.affects` | Optional instance IDs receiving cloud shadows; omitted means all lit owners, [] means none |
| `canopy.openness` | Required, 0–1; how many clusters let sun through: .3 is a few patches, .6 a broken canopy, .9 crowded; 0 gives no spots, 1 is fully neutral, matching no canopy |
| `canopy.scale` | Required, positive scene pixels; radius of a main leaf gap, capped at 16; a whole patch is about 3–4 times wider. Start near a tenth of the actor height |
| `canopy.sway` | Nonnegative scene pixels, default 1; bounded back-and-forth motion, 0 disables motion |
| `canopy.swaySpeed` | Nonnegative cycles/second, default .16; also paces the shimmer; 0 freezes the leaf field |
| `canopy.shimmer` | 0–1, default .55; share of gaps that slowly dim and return as leaves move |
| `canopy.floorY` | Optional scene Y where the ground begins. Below it, light on scenery is flattened 2.5:1 as a side view foreshortens the floor; above it, and on actors, light is stretched upright. Defaults to the source's first `shaftOpening` plane, then the first sky-following opening plane; with neither, everything counts as upright |
| `canopy.spotGain` | 0–32, default 14; 6 is subtle, 20 is strong; additional direct radiance in a spot, multiplied by source intensity/color, strength, visibility, receiver falloff and body/rim lighting |
| `canopy.affects` | Optional receiving instance IDs; omitted means all lit owners, [] means none; independent of clouds.affects |
| `canopy.area` | Optional scene-sized PixelSelection with sorted RLE start/length pairs; omitted means the whole scene, empty runs mean nowhere. Selects scenery; see below for actors |
| `bands` | Integer 0–8, default 0 for clouds and 4 for canopy; 0 gives binary hard edges; N > 0 gives at most N + 1 coverage levels per field |
| `strength` | 0–1, default .7; clouds block this fraction of direct sunlight; canopy reduces direct sunlight between spots by at most .1 × strength and scales the extra spot radiance |
| `shafts` | 0–2, default 0; additional atmospheric radiance, independent of post.halo; canopy air is a separate subtle field, never the surface-spot pattern |
| `height` | Nonnegative scene pixels; cloud plane above the scene top (default 80), or canopy plane separation (default 16) |
| `seed` | Finite number in [-1000000, 1000000], defaults 0 for clouds, 1 for canopy |

A pixel receives canopy only when its visible mask owner is listed in
`canopy.affects` (if provided) **and** its scene-pixel center is inside
`canopy.area` (if provided). Paint a region over the ground, stonework and lower
trunks while leaving distant trees and mist out; also list moving characters.
A shadow-casting owner, such as an actor, passes the area test wherever its
column crosses the painted region, so the light covers its whole body while the
haze behind it stays untouched. Actors walk through fixed world-space patches.
Pixels
excluded by either test receive the original source exactly. Clouds perform
their own owner test. Unknown instance IDs are rejected with a field-specific
validation error. The light's ordinary `affects` still limits its illumination.

Cloud noise projects toward the evaluated source with the same bounded side-view
shear as roof apertures. It translates at `speed` and evolves slowly on a third
noise axis. Canopy uses a jittered cell field: each open cell sums six soft gaps of
mixed size into one patch, and coarse grouping leaves bare ground between
patches. The lookup is a fixed four cells whatever the density. Canopy shear is
bounded so patches stay short even at low sun angles. Time changes a bounded
sway offset, never cumulative drift, and shimmer has no frame-to-frame jumps. Low-frequency air
shafts use the source shear separately. All shape decisions sample
`floor(p) + .5`; zoom cannot subdivide a scene pixel into different spot values.
Coverage/openness describe procedural thresholds, not the exact percentage of
a particular cropped view. No normals or 3D geometry are inferred.

Cloud transmission multiplies canopy base transmission and its additional spot
radiance. Ambient, other sources, point lights, unlit art and the foliage point
preset retain their behavior. The source's direct body/rim, existing shafts and
`followSky` roof/window illumination share its cover. Sky-following openings
weight covered sources separately by radiance/color; fixed openings remain
independent. Indirect opening bounce remains the existing diffuse approximation.
Fully covered clouds with strength 1 remove direct sunlight while retaining
ambient. Canopy never blocks more than 10% of direct sunlight between spots,
so it keeps at least 90% of the no-canopy illumination without changing lights
or ambient. New spot radiance retains painted albedo/ink, exposure and vignette.
It is added after the highlight shoulder and limited to .94 per premultiplied
channel before optional art grading, scaling all channels together so the hue
holds; already brighter original pixels are preserved. Lit paint moves 30%
toward its brightest channel, so skin turns pale in the sun, not orange.

The default gain is clearly visible with a sun of .3 and a day ambient of .78. Dense spots or full-frame brightening usually mean the receiving
area is too broad; increasing the global sun and reducing ambient is not needed.
Use `spotGain` for contrast and `scale`/`openness` for size/density.

The display work is bounded procedural evaluation at one projected point, with
no raymarch, CPU frame-pixel scan or GPU readback. A nearest-sampled RGBA atlas
holds at most two canopy areas; only immutable area changes, slot order or
dimensions upload it again. A separate 256 × 4 RGBA owner table (4 KiB) maps the
existing mask owner index to independent cloud/canopy receiving flags. Its cache
key uses the identity of each immutable affects list and the visible owner order.
Numeric edits, position/animation changes and clocks do not rebuild/upload that
table. Owner insertions/removals/reordering update it to preserve mask indices.
`FrameMetrics.canopyUploaded` and `coverReceiversUploaded` expose actual uploads.
Scene buffers, opening atlases and shadows exclude cover motion; their existing
counters test reuse across time. Static programs are retained across clock/hour
changes. Without cover, neither new child texture nor shader code is bound.

Use both instance filtering and a painted area to separate near and far parts of
one image. `selectionFromPixels` turns a painted byte mask into the RLE regions
that `canopy.area` and opening shapes use.

## Relief lighting

`relief` relights the painted scene from one scene-sized image, so light falls the
way the painting is built: eaves shade walls, buildings and trees throw shadows
over the ground, and the sun's side of the painting warms up. It runs once in scene
resolution between the scene buffers and the display shader, and again only when
the direction (hour) or the scene buffers change. Frames in between reuse it.

```json
"relief": { "image": "palace-relief", "rise": "right", "rays": 0.3, "seed": 3 }
```

| Channel | Meaning |
| --- | --- |
| R, G | Surface normal, 128 = facing the viewer; R grows to the right, G grows upward. Used only when `surface` is above 0; otherwise fill with 128 |
| B 0–252 | Height above the object's ground contact line, in scene pixels; 0 is ground |
| B 253 | Backdrop: takes light, neither throws nor receives a cast shadow |
| B 254 | Distant scenery: soft light and colored haze |
| B 255 | Open sky: untouched except for shafts of light |

Use an opaque RGB image. Alpha would premultiply the data on some decoders.

| Field | Range and behavior |
| --- | --- |
| `image` | Required key of the relief image, exactly the scene size |
| `rise` | `left` (default) or `right`; side of the painting the sun and moon rise from |
| `gap` | Optional point in scene pixels. Shafts come from this painted opening instead of the moving sun |
| `surface` | 0–2, default 0; embosses the painting from its normals, up to 1.7 times stronger in low sun. Hand-drawn detail quickly looks like 3D blocks, so leave it at 0 for finished paintings |
| `shadow` | 0–1, default .55; cast shadow strength |
| `depth` | 1–120, default 26; assumed thickness of a painted object on the ground |
| `rays` | 0–1, default .35; light seen in the air between silhouettes, strongest in low sun. Dark paint on near objects (a doorway, a room) stays dark unless `gap` is set |
| `haze` | 0–1, default .08; colored air over distant scenery |
| `seed` | Finite number; varies the streaks in the shafts |

`reliefLight(relief, hour)` returns the same direction for host-drawn actors:
`slope` is how far a foot shadow leans toward the source per pixel of height,
`strength` fades to 0 while the sun and moon change places.

## Recorded-frame ownership

The renderer publishes immutable `SkPicture` frames to its platform view.
It never places cache `SkImage` wrappers in deferred React ImageShader props.
Each cache has one current generation plus explicit leases for in-flight
recordings; a retired generation is disposed only after its last lease releases.
A completed picture owns native references to its image shaders, so it remains
valid after cache image handles and shader handles are disposed. Delayed-frame
and real CanvasKit regressions exercise this across hundreds of animation frames.

The web canvas draws a replacement picture synchronously before the previous
picture wrapper is disposed. Its last picture follows the canvas lifetime;
CanvasKit's smart-pointer finalizer frees
that last wrapper when the view becomes unreachable. This is at most one published
picture per view, rather than an unbounded image queue or a timer-based grace period.
Native hands a native picture reference to the view on the UI thread before
releasing its wrapper; the view retains concurrent draws and exit-animation frames.
Existing Reanimated 4/worklets support supplies the native UI runtime.

The Moonlight preset uses intensity .3: a faint cool fill under lantern light,
with its shadows and cycle retained.

## Refresh profiling

`FrameMetrics` separates surface allocation/clear, shader setup, scene draw calls,
flush/snapshot and shadow readback. With GPU rendering, draw-call timings measure
submission; fence the final display in your own benchmark to include GPU work.
The live web/native paths have no scene or shadow readback. The explicit web
`?renderer=cpu-baseline` diagnostic retains the prior raster/transfer path solely
to measure the regression. It never changes the saved scene.

Raster timings from the headless adapter isolate the shaders on a CPU. They are
not GPU results; measure those in a browser or on a device.

## Art-directed lighting

Scenes without the new mask, opening lights or non-neutral grade use the original
shader unchanged. Neutral grade is white tints, contrast 1 and saturation 1.
Real CanvasKit regressions retain byte equality with the earlier lighting path.

`scene.lightMask: { image: "hall-light-mask", reach: true }` references a PNG in
the host image registry, exactly matching `scene.size`. R stores darkness (0
unchanged, 255 maximum darkening); G stores sun reach (0 blocked, 255 allowed). B is
reserved and A is 255. Darkness reduces ambient to `post.darknessFloor` at most
(default .25, range .01–1), retaining readable detail under full paint. A light's optional
`obeyDarkness` applies to its surface illumination. Haze/dust are never cut by
the darkness mask: multiplying air by painted polygons produced clipped edges
and curved-looking night columns. Directional/opening
lights and point lights with `sky: true` obey reach. Omitted `reach` leaves sky
landing unrestricted, so painting darkness does not implicitly block every sky
light. Masks change illumination, never the source PNG.

`type: "opening"` lights have no instance or anchor. Required ordinary light
fields are id, color, intensity and softness. Their `opening` contains:

| Field | Meaning |
| --- | --- |
| `shape` | `{ width, height, runs }`, scene-sized binary selection; sorted row-major start/length pairs |
| `kind` | `"roof"` (default) or `"window"` |
| `wall` | Required for a window: `"left"` or `"right"` |
| `planes` | One or two `{ y, depth?, wallY? }` receiving lines; depth defaults to .45; optional `wallY` is the floor/back-wall seam |
| `followSky` | Default true: use evaluated scene Sun/Moon color, strength and direction |
| `haze` | Shaft brightness, 0–2; default .5 |
| `bounce` | Broad indirect fill from each projected floor patch, 0–1; omitted means 0 |
| `hazeDepth` | Extra far-wall shaft lift, 0–1; omitted means uniform haze |
| `dust` | `{ count, speed }`; up to 1000 one-source-pixel motes, only inside shafts |
| `skyTint` | Default true: selected sky becomes blue by day, orange at dusk and deep blue with stars at night |
| `colorOverride` | Use the authored color while retaining the inherited direction/strength |

Shape pixels, lattice bars and gaps project onto every receiving plane. Softness
0 keeps pixel-hard patch edges; other values soften them at scene resolution.
Projection foreshortens horizontal travel for a side-view floor. A fixed `angle`
overrides the inherited source angle. `followSky: false` uses authored angle,
color and intensity; the ordinary `time` schedule can still fade it. Without
authored sky sources, the standard sun and faint moon arcs are used. Explicit
disabled sources remain off. Scenes containing openings use the shared
art-directed sky schedule for both sky sources and openings: sun rises 05:30–06:30,
retains at least 85% authored strength until 17:30, then fades by 18:30. Moon fades
in 18:30–19:30 and out 04:30–05:30. Dim blue twilight illumination bridges both
handoffs. Sunlight warms toward #ff9a4a around 06:30/17:30. The source/sky tint
use one palette, and direction blends over two hours separately from strength;
bounded source tilt keeps late-day patches within the authored scene. Scenes
without openings retain their original directional cycles and pixels. Disabling
both authored sky sources still extinguishes the opening.

Sky sources may use `affects: []` to drive openings without flooding the whole
room with fill. Opening intensity multiplies that evaluated sky strength. Each
opening consumes one of the sixteen light slots; optional ground shadows share
the four-shadow budget. Receiving sprites get the patch/shaft illumination and
source-facing rim through the same owner/`affects` path as the backdrop. A shaft
can pass through air outside the painted receiving plane; a caster in it still
receives light. Set `skyTint: false` on an opening into an interior instead of sky.

Roof shafts lean about 35 degrees at 07:00/17:00 and remain vertical at noon.
Low elevation stretches patches along their horizontal travel. An optional
`wallY` lets the landing move toward the seam and then up the wall/shelf fronts;
this explicitly extends the floor-only painted reach area to the cached pane
silhouette. Painted darkness still applies. Omitting `wallY` keeps floor-only
landing. The wall line, projection and bounce bounds share CPU-resolved geometry.

A wall window projects horizontally inward with reach proportional to
`1/tan(elevation)`. Left windows receive morning sun, right windows afternoon
sun, fading smoothly around noon and through the sky handoff. Opposite-facing
windows retain only a faint, shapeless local sky glow. Moon beams use the same
geometry and the much lower evaluated moon strength. Window projection scans
source columns rather than dividing a tall aperture by its height, with direct
patch strength capped at 60% of the equivalent roof opening. Shaft density is
normalized by selected glass area per source row, so sparse perspective panes
retain the same brightness as fuller windows. Window haze gets a 2.7× response
in CPU-prepared uniforms, with incidence applied after its density shoulder to
preserve the late-morning fade. The authored window receiving plane defines
its patch area even outside a roof-only painted reach strip; darkness still
applies. Window softness has a
small minimum for a hazy band and gentle lattice footprint.

Above a `wallY` seam, the patch's vertical scale grows toward the real source
height with wall climb. Both edges and lattice are feathered; wall reflection
is dimmed up to 50% and clipped to the actual shaft. Floor projection retains
its existing depth/stretch when wall climb is inactive. The deformation runs
only in the cached scene-resolution opening pass.

`post.spriteShoulder` (0–1, default .75; 0 disables) compresses strong opening
illumination on sprites and keeps additive glare proportional to source color.
A hue-preserving highlight shoulder retains warm saturated skin and dark hair.
It does not affect the backdrop: full-scene non-casting layers are classified
as backdrop by the CPU. Other owners, including non-casting sprites, receive
the shoulder. Scenes without openings keep their earlier display behavior.

`post.shadowTint`, `highlightTint` (#RRGGBB), `contrast` and `saturation` (0–3)
grade the final lit color. White/1 values are neutral. Darkening masks and the
existing vignette, exposure and rim controls remain independent.

Optional `ambient.dusk: { color, intensity }` opts into a smooth three-color
interior palette: day plateaus 07:30–16:30, dusk anchors at 06:00/18:00, and
night plateaus 19:30–04:30. Interpolation uses smoothstep between anchors;
brightness can remain nearly constant while hue changes. Without `dusk`, the
original day/night sine interpolation is unchanged. Optional
`post.shadowTintDusk` and `post.shadowTintNight` use the same sky palette for
the shadow grade; absent fields retain the original fixed tint.

Opening bounce is an analytic, diffuse fill in the existing display pass. Shape
area/centroid/bounds are cached once per immutable selection. Each receiving
plane projects that footprint with the same shear/depth as its patch;
offscreen area loses energy. Three fixed CPU source taps estimate average
backdrop reflectance under the footprint once per frame, multiplied by source color, intensity,
projected area and `bounce`. One source-mask tap suppresses reach-blocked/painted
landing energy. This is a bounded approximation, not a pixel-accurate irradiance
integral. Its broad flat center spreads about 85 px sideways, 95 px upward and
32 px downward, with no specular or concentrated hotspot. Receiving `affects`
and the ambient darkness floor apply to indirect fill. No new pass, CPU pixel
scan during playback, GPU readback or per-frame texture upload is added. Bounce,
haze depth, colors and intensity do not invalidate opening geometry. With
`bounce` omitted/0, earlier opening scenes retain their pixels. `hazeDepth`
gently lifts air behind foreground scenery while leaving foreground haze unchanged.

Pass decoded unlit RGBA as `HeavenloomCanvas.sourcePixels` (`SourcePixels`).
Keep a copy while decoding each source PNG, before GPU upload. The headless
CanvasKit adapter caches source pixels once per input image, or accepts
`options.sourcePixels`. A host that omits them gets neutral .3 reflectance.
Only a few source taps are needed per patch; no CPU scene rasterization occurs.
The JS frame resolves ambient, the shared sun/moon mix, shadow grade, patch
extents and reflected radiance before transporting numeric uniforms to native.
The display shader only evaluates spatial falloff. It performs no bounce texture
sampling, palette interpolation or source-pixel analysis.

Static program variants separate legacy lighting, mask/grade, openings and
openings with bounce. Each has a no-shadow variant that omits the visibility
child and sample instructions. A scene without art features uses the unchanged
legacy shader; a mask-only scene has no opening-map child or dust/sky code.
Bounce 0 has no bounce function or uniform block. Variants compile once per
renderer and are retained across hour/flicker/animation changes. `FrameMetrics`
reports the variant, a stable shader hash and compile counts to detect churn.

Opening RLE is decoded, bounded and assigned stable per-pane variation only when
the shape changes. One GPU atlas stores exact projected patches, shaft density
and sky selection. The bounded shaft scan uses at most 128 source rows for roofs
or source columns for windows. Patch sampling uses the
original selection at every size. The atlas is rebuilt only for shape, direction,
elevation, kind/wall, softness or receiving-plane changes, using the display's GPU context. Dust clocks,
light colors/intensities and caster animation reuse it. There is no playback
pixel analysis, mask readback, per-mote JS object or display-resolution raymarch.
Immutable shape objects are also reused by native worklet transport. Recorded
pictures retain their image references across atlas replacements and disposal.

When shadows are disabled, no visibility texture is allocated or bound.
CPU/CanvasKit parity and delayed-picture tests cover both program variants.

Directional/opening lights skip point-distance and procedural-pattern work in
the display pass. Ordinary circular point lights use a CPU-prepared flag to
skip rotation/stretch/pattern math; authored patterned or elliptical lights keep
their previous calculation. All eight variants are compared byte-for-byte with
a frozen reference calculation on real CanvasKit surfaces.

Web picture slots explicitly release their last picture after stopping redraws
or detaching the raster consumer at unmount. GPU commands retain their native
references, so neither this cleanup nor cache replacement waits for JavaScript
garbage collection. Native handle-count replay covers scene/shadow refreshes,
changing sky direction, fixed-direction openings, and repeated view teardown.
