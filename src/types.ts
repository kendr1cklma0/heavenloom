/** All coordinates use source pixels, before atlas trimming or mirroring.
 * (0, 0) is the top-left edge; pixel (x, y) has center (x + .5, y + .5).
 * A foot pivot may therefore sit on the bottom edge at sourceSize.height.
 */
export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Rect extends Point, Size {}
export interface Anchor extends Point {
  enabled?: boolean;
  /** Degrees clockwise from the +x axis; mirroring maps angle to 180 - angle. */
  angle?: number;
  order?: 'front' | 'back';
}
export interface SpriteFrame {
  /** Keys in the host's image registry, not filesystem paths owned by core. */
  image: string;
  /** Optional emission mask with the same atlas layout as image. */
  emissiveImage?: string;
  rect: Rect;
  /** Position of this cropped frame within the original source canvas. */
  trim: Point;
  durationMs: number;
  anchors?: Record<string, Anchor>;
}
export interface SpriteAsset {
  sourceSize: Size;
  pivot: Point;
  frames: SpriteFrame[];
}
export interface SceneInstance extends Point {
  id: string;
  /** Optional editor display name; IDs remain stable references. */
  name?: string;
  asset: string;
  z?: number;
  /** Positive integer; display zoom belongs to the host, outside the scene. */
  scale?: number;
  flipX?: boolean;
  visible?: boolean;
  /** Painted alternatives crossfade with the shared sky schedule. */
  time?: 'always' | 'day' | 'dusk' | 'night';
  /** False preserves painted color and excludes all lighting/shadows/post. */
  lit?: boolean;
  offsetMs?: number;
  loop?: boolean;
  castShadow?: boolean;
  /** Contact line in untrimmed source pixels; defaults to asset.pivot.y. */
  groundY?: number;
}
export interface LightEffect {
  shape: 'point' | 'beam' | 'foliage' | 'water' | 'caustics';
  /** Local degrees clockwise from +x, also follows anchor angle and mirroring. */
  angle?: number;
  spread?: number;
  /** Width relative to radius; useful for water streaks and oval glows. */
  aspect?: number;
  speed?: number;
  /** Procedural pattern size in scene pixels. */
  patternScale?: number;
  pulse?: number;
  /** Scene-pixel wandering radius, e.g. fireflies. */
  drift?: number;
}
export interface SceneLight {
  id: string;
  /** Optional editor display name; IDs remain stable references. */
  name?: string;
  type?: 'point' | 'directional' | 'opening';
  /** Required for point lights; absent for directional lights. */
  instance?: string;
  anchor?: string;
  color: string;
  intensity: number;
  /** Scene pixels, independent of the attached sprite's scale. */
  radius?: number;
  softness: number;
  flicker?: number;
  effect?: LightEffect;
  enabled?: boolean;
  /** Omitted means every visible instance. */
  affects?: string[];
  /** Direction toward the source, clockwise from +x. Directional lights only. */
  angle?: number;
  elevation?: number;
  /** Directional haze, 0..1. Legacy shafts follow post.halo. */
  shafts?: number;
  /** Opt-in aperture shafts. Reuses roof/window projection; no effect when omitted.
   * Radiance is six times resolved source intensity times shafts. */
  shaftOpening?: ShaftOpening;
  clouds?: CloudCover;
  canopy?: CanopyCover;
  cycle?: 'sun' | 'moon' | 'none';
  /** Optional schedule, evaluated with scene.hour. Defaults to always. */
  time?: 'always' | 'day' | 'night';
  shadows?: boolean;
  side?: 'front' | 'back';
  /** Sky lights obey the painted sun-reach channel. */
  sky?: boolean;
  /** Opt in to painted darkness as well as ambient darkening. */
  obeyDarkness?: boolean;
  opening?: OpeningLight;
}
/** Sorted [start, length] pairs in a scene-sized row-major binary image. */
export interface PixelSelection extends Size {
  runs: number[];
}
export interface SkyCoverOptions {
  /** Omitted receives on all owners. Immutable instance-id list. */
  affects?: string[];
  scale: number;
  bands?: number;
  strength?: number;
  shafts?: number;
  height?: number;
  seed?: number;
}
export interface CloudCover extends SkyCoverOptions {
  coverage: number;
  speed: number;
}
export interface CanopyCover extends SkyCoverOptions {
  /** Share of leaf gaps that let sun through, 0..1. */
  openness: number;
  /** Additional source-colored spot radiance, 0..32; default 14. */
  spotGain?: number;
  /** Scene-space floor boundary for non-casting paint; otherwise use an opening plane. */
  floorY?: number;
  /** Fraction of leaf gaps that shimmer, 0..1; default .55. Follows swaySpeed. */
  shimmer?: number;
  sway?: number;
  swaySpeed?: number;
  /** Painted scenery that receives. Shadow-casting owners (actors) receive
   * wherever their column crosses it, so nothing behind them needs painting. */
  area?: PixelSelection;
}
export interface ResolvedSkyCover {
  id: string;
  angle: number;
  clouds?: CloudCover;
  canopy?: CanopyCover;
  floorY?: number;
}
export interface ReceivingPlane {
  y: number;
  depth?: number;
  /** Floor/back-wall seam, in scene pixels. */ wallY?: number;
}
export interface OpeningLight {
  /** Omitted preserves the roof aperture projection. */
  kind?: 'roof' | 'window';
  wall?: 'left' | 'right';
  shape: PixelSelection;
  planes: ReceivingPlane[];
  /** Default true: inherit the scene sun/moon. False uses light angle/color/time. */
  followSky?: boolean;
  /** False for openings that reveal an interior rather than painted sky. */
  skyTint?: boolean;
  colorOverride?: boolean;
  haze?: number;
  /** Indirect floor fill; omitted/0 preserves earlier scenes. */
  bounce?: number;
  /** Extra far-wall shaft lift, 0..1; omitted keeps uniform haze. */
  hazeDepth?: number;
  dust?: { count: number; speed: number };
}
export interface ShaftOpening extends OpeningLight {
  /** Optional atmospheric tint; omitted inherits the source without changing actor illumination. */
  tint?: string;
}
export interface SceneLightMask {
  image: string;
  reach?: boolean;
}
/** Painted depth: lets the scene sun and moon shade, cast shadows and send
 * light through the painting. Omitted scenes render exactly as before. */
export interface SceneRelief {
  /** Scene-sized image: R/G normal (right/up), B height above the ground
   * contact line in scene pixels; 253 = backdrop without cast shadows,
   * 254 = distant scenery, 255 = open sky. */
  image: string;
  /** Side of the painting the sun and moon rise from. Defaults to left. */
  rise?: 'left' | 'right';
  /** Painted opening (a cave mouth, a hole in the canopy) the shafts come from.
   * Omitted follows the sun and moon across the sky. */
  gap?: Point;
  /** Painted surface detail, 0..2. */
  surface?: number;
  /** Cast shadow strength, 0..1. */
  shadow?: number;
  /** Assumed thickness of a painted object in ground pixels, 1..120. */
  depth?: number;
  /** Light seen in the air between silhouettes, 0..1. */
  rays?: number;
  /** Colored air over distant scenery, 0..1. */
  haze?: number;
  seed?: number;
}
export interface ResolvedRelief {
  image: string;
  /** Changes only when the relit color would. */
  key: string;
  uniforms: number[];
}
export interface AmbientLight {
  color: string;
  intensity: number;
}
/** Shadow defaults and display post effects; omitted values use renderer defaults. */
export interface ScenePost {
  /** Opening-lit sprite glare compression, 0 disables. Defaults to .75. */
  spriteShoulder?: number;
  /** Edge darkening, from 0 (off) to 1. Defaults to 0. */
  vignette?: number;
  /** Nonnegative gaussian halo multiplier. Defaults to 1. */
  halo?: number;
  /** Nonnegative exposure multiplier. Defaults to 1. */
  exposure?: number;
  /** Optional night exposure, blended with skyWeights.night. Day/dusk and
   * external actor lighting retain exposure; omission preserves all pixels. */
  nightExposure?: number;
  shadowStrength?: number;
  shadowSoftness?: number;
  rim?: number;
  shadowTint?: string;
  highlightTint?: string;
  contrast?: number;
  saturation?: number;
  /** Minimum retained ambient under a full painted darkness mask. Default .25. */
  darknessFloor?: number;
  /** Optional sky palette for the shadow grade, independent of its strength. */
  shadowTintDusk?: string;
  shadowTintNight?: string;
}
/** Import-time editor decisions. Playback consumes only the saved anchors/lights. */
export interface LightSourceObservation extends Point {
  enabled: boolean;
  confidence: number;
}
export interface LightSourceRecord {
  id: string;
  instance: string;
  anchor: string;
  lightId?: string;
  status: 'pending' | 'kept' | 'rejected';
  seedFrame: number;
  color: string;
  score: number;
  observations: LightSourceObservation[];
  /** Frame topology without anchors, so edited art can invalidate old tracking. */
  assetSignature: string;
  createdLight?: boolean;
  previousAnchor?: string;
}
export interface Scene {
  heavenloom: 1;
  id: string;
  size: Size;
  hour: number;
  ambient: { day: AmbientLight; dusk?: AmbientLight; night: AmbientLight };
  assets: Record<string, SpriteAsset>;
  instances: SceneInstance[];
  lights: SceneLight[];
  post?: ScenePost;
  lightMask?: SceneLightMask;
  relief?: SceneRelief;
  authoring?: { lightSources: LightSourceRecord[] };
}
export type HeavenloomScene = Scene;
export interface ResolvedAnchor extends Point {
  angle?: number;
  order?: 'front' | 'back';
}
export interface ResolvedDraw extends Point, Size {
  opacity?: number;
  time?: SceneInstance['time'];
  lit?: boolean;
  instanceId: string;
  assetId: string;
  frameIndex: number;
  image: string;
  emissiveImage?: string;
  rect: Rect;
  scale: number;
  flipX: boolean;
  z: number;
  anchors: Record<string, ResolvedAnchor>;
  castShadow?: boolean;
  /** Scene-space ground/contact line and pivot x. */
  groundY?: number;
  pivotX?: number;
}
export interface ResolvedLight extends Point {
  id: string;
  sourceInstanceId: string;
  color: string;
  intensity: number;
  radius: number;
  softness: number;
  affects: string[];
  effect?: LightEffect & { time: number };
  type?: 'point' | 'directional' | 'opening';
  angle?: number;
  elevation?: number;
  shafts?: number;
  shadows?: boolean;
  side?: 'front' | 'back';
  /** Stable authored/cycle strength, before visual flicker. */
  shadowIntensity?: number;
  /** Lights without a type keep the original flat calculation until opted in. */
  lightingModel?: boolean;
  sky?: boolean;
  obeyDarkness?: boolean;
  opening?: OpeningLight;
  /** Contributions of the (at most two) covered sky sources. */
  skyCoverWeights?: number[];
  skyCoverColors?: number[][];
}
export interface ResolvedFrame extends Size {
  hour: number;
  ambient: AmbientLight;
  draws: ResolvedDraw[];
  lights: ResolvedLight[];
  lightMask?: SceneLightMask;
  relief?: ResolvedRelief;
  timeSeconds?: number;
  skyCovers?: ResolvedSkyCover[];
  skyCoverAreaKey?: string;
  skyCoverReceiverKey?: string;
}
