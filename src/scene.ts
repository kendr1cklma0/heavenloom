import type {
  AmbientLight,
  Point,
  ResolvedAnchor,
  ResolvedDraw,
  ResolvedFrame,
  Scene,
  Size,
  SpriteAsset,
} from './types.ts';
import { openingSky, sceneSkyLight } from './openings.ts';
import { resolveRelief } from './relief.ts';
import { artDirectionalAt, skyAmbient, skyWeights } from './skyCycle.ts';
import { skyCoverAreaKey, skyCoverReceiverKey } from './skyCover.ts';

const fail = (path: string, expected: string): never => {
  throw new Error(`Heavenloom: ${path} ${expected}`);
};
const object = (v: unknown, path: string): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, 'must be an object');
  return v as Record<string, unknown>;
};
const number = (v: unknown, path: string, min = -Infinity, max = Infinity): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
    fail(path, `must be a finite number in [${min}, ${max}]`);
  return v as number;
};
const integer = (v: unknown, path: string, min = 0): number => {
  const n = number(v, path, min);
  if (!Number.isSafeInteger(n)) fail(path, 'must be a safe integer');
  return n;
};
const text = (v: unknown, path: string): string => {
  if (typeof v !== 'string' || v.trim().length === 0) fail(path, 'must be a nonempty string');
  return v as string;
};
const bool = (v: unknown, path: string): void => {
  if (v !== undefined && typeof v !== 'boolean') fail(path, 'must be a boolean');
};
const color = (v: unknown, path: string): void => {
  if (typeof v !== 'string' || !/^#[\da-f]{6}$/i.test(v)) fail(path, 'must be #RRGGBB');
};
const point = (v: unknown, path: string): Point => {
  const p = object(v, path);
  number(p.x, `${path}.x`);
  number(p.y, `${path}.y`);
  return p as unknown as Point;
};
const size = (v: unknown, path: string): Size => {
  const p = object(v, path);
  integer(p.width, `${path}.width`, 1);
  integer(p.height, `${path}.height`, 1);
  return p as unknown as Size;
};
const array = (v: unknown, path: string): unknown[] => {
  if (!Array.isArray(v)) fail(path, 'must be an array');
  return v as unknown[];
};
const ambient = (v: unknown, path: string): void => {
  const a = object(v, path);
  color(a.color, `${path}.color`);
  number(a.intensity, `${path}.intensity`, 0);
};
const own = (value: object, key: string): boolean => Object.hasOwn(value, key);

function validateSelection(value: unknown, path: string, sceneSize: Size) {
  const shape = object(value, path);
  const dimensions = size(shape, `${path}`);
  if (dimensions.width !== sceneSize.width || dimensions.height !== sceneSize.height)
    fail(`${path}`, 'must match scene.size');
  const runs = array(shape.runs, `${path}.runs`);
  let end = 0;
  if (runs.length % 2 || runs.length > dimensions.width * dimensions.height * 2)
    fail(`${path}.runs`, 'must contain start/length pairs');
  for (let i = 0; i < runs.length; i += 2) {
    const start = integer(runs[i], `${path}.runs[${i}]`),
      length = integer(runs[i + 1], `${path}.runs[${i + 1}]`, 1);
    if (start < end || start + length > dimensions.width * dimensions.height)
      fail(`${path}.runs`, 'must be sorted, disjoint and inside the scene');
    end = start + length;
  }
}
function validateCover(
  value: unknown,
  path: string,
  canopy: boolean,
  sceneSize: Size,
  ids: ReadonlySet<string>,
) {
  const cover = object(value, path),
    amount = canopy ? 'openness' : 'coverage';
  number(cover[amount], path + '.' + amount, 0, 1);
  number(cover.scale, path + '.scale', Number.MIN_VALUE);
  if (!canopy) number(cover.speed, path + '.speed');
  if (cover.strength !== undefined) number(cover.strength, path + '.strength', 0, 1);
  if (cover.shafts !== undefined) number(cover.shafts, path + '.shafts', 0, 2);
  if (cover.height !== undefined) number(cover.height, path + '.height', 0);
  if (cover.seed !== undefined) number(cover.seed, path + '.seed', -1000000, 1000000);
  if (cover.bands !== undefined) {
    integer(cover.bands, path + '.bands');
    number(cover.bands, path + '.bands', 0, 8);
  }
  if (cover.affects !== undefined)
    for (const [i, target] of array(cover.affects, path + '.affects').entries()) {
      const id = text(target, `${path}.affects[${i}]`);
      if (!ids.has(id)) fail(`${path}.affects[${i}]`, `references missing instance ${id}`);
    }
  if (canopy) {
    if (cover.spotGain !== undefined) number(cover.spotGain, path + '.spotGain', 0, 32);
    if (cover.floorY !== undefined) number(cover.floorY, path + '.floorY', 0, sceneSize.height);
    if (cover.shimmer !== undefined) number(cover.shimmer, path + '.shimmer', 0, 1);
    for (const key of ['sway', 'swaySpeed'])
      if (cover[key] !== undefined) number(cover[key], path + '.' + key, 0);
    if (cover.area !== undefined) validateSelection(cover.area, path + '.area', sceneSize);
  }
}

function validateOpening(value: unknown, path: string, sceneSize: Size) {
  const opening = object(value, path),
    shape = object(opening.shape, `${path}.shape`);
  if (opening.kind !== undefined && !['roof', 'window'].includes(opening.kind as string))
    fail(`${path}.kind`, 'must be roof or window');
  if (opening.wall !== undefined && !['left', 'right'].includes(opening.wall as string))
    fail(`${path}.wall`, 'must be left or right');
  if (opening.kind === 'window' && opening.wall === undefined)
    fail(`${path}.wall`, 'is required for a window');
  validateSelection(shape, `${path}.shape`, sceneSize);
  const planes = array(opening.planes, `${path}.planes`);
  if (planes.length < 1 || planes.length > 2) fail(`${path}.planes`, 'requires one or two receiving planes');
  for (const value of planes) {
    const plane = object(value, `${path}.planes[]`);
    number(plane.y, `${path}.planes[].y`, 0, sceneSize.height);
    if (plane.depth !== undefined) number(plane.depth, `${path}.planes[].depth`, 0.05, 2);
    if (plane.wallY !== undefined) number(plane.wallY, `${path}.planes[].wallY`, 0, sceneSize.height);
  }
  bool(opening.followSky, `${path}.followSky`);
  bool(opening.skyTint, `${path}.skyTint`);
  bool(opening.colorOverride, `${path}.colorOverride`);
  if (opening.haze !== undefined) number(opening.haze, `${path}.haze`, 0, 2);
  for (const key of ['bounce', 'hazeDepth'])
    if (opening[key] !== undefined) number(opening[key], `${path}.${key}`, 0, 1);
  if (opening.dust !== undefined) {
    const dust = object(opening.dust, `${path}.dust`);
    number(dust.count, `${path}.dust.count`, 0, 1000);
    number(dust.speed, `${path}.dust.speed`, 0, 10);
  }
}

/** Validate at the JSON boundary, once; resolveFrame then consumes typed data. */
export function validateScene(value: unknown): Scene {
  const s = object(value, 'scene');
  if (s.heavenloom !== 1) fail('scene.heavenloom', 'must be supported version 1');
  text(s.id, 'scene.id');
  size(s.size, 'scene.size');
  number(s.hour, 'scene.hour', 0, 24);
  if (s.hour === 24) fail('scene.hour', 'must be less than 24');
  const a = object(s.ambient, 'scene.ambient');
  ambient(a.day, 'scene.ambient.day');
  ambient(a.night, 'scene.ambient.night');
  if (a.dusk !== undefined) ambient(a.dusk, 'scene.ambient.dusk');
  if (s.post !== undefined) {
    const post = object(s.post, 'scene.post');
    if (post.vignette !== undefined) number(post.vignette, 'scene.post.vignette', 0, 1);
    if (post.halo !== undefined) number(post.halo, 'scene.post.halo', 0);
    if (post.exposure !== undefined) number(post.exposure, 'scene.post.exposure', 0);
    if (post.nightExposure !== undefined) number(post.nightExposure, 'scene.post.nightExposure', 0);
    for (const key of ['shadowStrength', 'shadowSoftness', 'rim'])
      if (post[key] !== undefined) number(post[key], `scene.post.${key}`, 0, 1);
    for (const key of ['shadowTint', 'shadowTintDusk', 'shadowTintNight', 'highlightTint'])
      if (post[key] !== undefined) color(post[key], `scene.post.${key}`);
    for (const key of ['contrast', 'saturation'])
      if (post[key] !== undefined) number(post[key], `scene.post.${key}`, 0, 3);
    if (post.darknessFloor !== undefined) number(post.darknessFloor, 'scene.post.darknessFloor', 0.01, 1);
    if (post.spriteShoulder !== undefined) number(post.spriteShoulder, 'scene.post.spriteShoulder', 0, 1);
  }
  if (s.lightMask !== undefined) {
    const mask = object(s.lightMask, 'scene.lightMask');
    text(mask.image, 'scene.lightMask.image');
    bool(mask.reach, 'scene.lightMask.reach');
  }
  if (s.relief !== undefined) {
    const relief = object(s.relief, 'scene.relief');
    text(relief.image, 'scene.relief.image');
    if (relief.rise !== undefined && relief.rise !== 'left' && relief.rise !== 'right')
      fail('scene.relief.rise', 'must be left or right');
    if (relief.gap !== undefined) point(relief.gap, 'scene.relief.gap');
    if (relief.surface !== undefined) number(relief.surface, 'scene.relief.surface', 0, 2);
    for (const key of ['shadow', 'rays', 'haze'])
      if (relief[key] !== undefined) number(relief[key], `scene.relief.${key}`, 0, 1);
    if (relief.depth !== undefined) number(relief.depth, 'scene.relief.depth', 1, 120);
    if (relief.seed !== undefined) number(relief.seed, 'scene.relief.seed');
  }
  const assets = object(s.assets, 'scene.assets');
  for (const [id, value] of Object.entries(assets)) {
    text(id, 'asset key');
    const path = `assets.${id}`,
      asset = object(value, path);
    const source = size(asset.sourceSize, `${path}.sourceSize`);
    point(asset.pivot, `${path}.pivot`);
    const frames = array(asset.frames, `${path}.frames`);
    if (!frames.length) fail(`${path}.frames`, 'must have at least one frame');
    frames.forEach((value, i) => {
      const p = `${path}.frames[${i}]`,
        f = object(value, p);
      text(f.image, `${p}.image`);
      if (f.emissiveImage !== undefined) text(f.emissiveImage, `${p}.emissiveImage`);
      const rect = object(f.rect, `${p}.rect`);
      size(rect, `${p}.rect`);
      integer(rect.x, `${p}.rect.x`);
      integer(rect.y, `${p}.rect.y`);
      const trim = object(f.trim, `${p}.trim`);
      integer(trim.x, `${p}.trim.x`);
      integer(trim.y, `${p}.trim.y`);
      if (
        (trim.x as number) + (rect.width as number) > source.width ||
        (trim.y as number) + (rect.height as number) > source.height
      )
        fail(p, 'crop must fit the untrimmed sourceSize');
      number(f.durationMs, `${p}.durationMs`, Number.MIN_VALUE);
      if (f.anchors !== undefined)
        for (const [name, value] of Object.entries(object(f.anchors, `${p}.anchors`))) {
          text(name, `${p}.anchor key`);
          const anchorPath = `${p}.anchors.${name}`,
            anchor = object(value, anchorPath);
          point(anchor, anchorPath);
          bool(anchor.enabled, `${anchorPath}.enabled`);
          if (anchor.angle !== undefined) number(anchor.angle, `${anchorPath}.angle`);
          if (anchor.order !== undefined && anchor.order !== 'front' && anchor.order !== 'back')
            fail(`${anchorPath}.order`, 'must be front or back');
        }
    });
    const duration = frames.reduce<number>((sum, f) => sum + (f as { durationMs: number }).durationMs, 0);
    if (!Number.isFinite(duration) || duration <= 0)
      fail(`${path}.frames`, 'total duration must be finite and positive');
  }
  const instances = array(s.instances, 'scene.instances'),
    ids = new Set<string>();
  for (const [index, value] of instances.entries()) {
    const p = `instances[${index}]`,
      instance = object(value, p),
      id = text(instance.id, `${p}.id`);
    if (instance.name !== undefined) text(instance.name, `${p}.name`);
    if (ids.has(id)) fail(`${p}.id`, 'must be unique');
    ids.add(id);
    const asset = text(instance.asset, `${p}.asset`);
    if (!own(assets, asset)) fail(`${p}.asset`, `references missing asset ${asset}`);
    point(instance, p);
    if (instance.z !== undefined) number(instance.z, `${p}.z`);
    if (instance.scale !== undefined) integer(instance.scale, `${p}.scale`, 1);
    if (instance.offsetMs !== undefined) number(instance.offsetMs, `${p}.offsetMs`);
    bool(instance.flipX, `${p}.flipX`);
    bool(instance.visible, `${p}.visible`);
    bool(instance.loop, `${p}.loop`);
    bool(instance.castShadow, `${p}.castShadow`);
    bool(instance.lit, `${p}.lit`);
    if (instance.time !== undefined && !['always', 'day', 'dusk', 'night'].includes(instance.time as string))
      fail(`${p}.time`, 'must be always, day, dusk or night');
    if (instance.groundY !== undefined)
      number(instance.groundY, `${p}.groundY`, 0, (assets[asset] as SpriteAsset).sourceSize.height);
  }
  if (array(s.lights, 'scene.lights').length > 16) fail('scene.lights', 'supports at most 16 lights');
  const lightIds = new Set<string>();
  let coveredLights = 0;
  for (const [index, value] of array(s.lights, 'scene.lights').entries()) {
    const p = `lights[${index}]`,
      light = object(value, p),
      id = text(light.id, `${p}.id`);
    if (light.name !== undefined) text(light.name, `${p}.name`);
    if (lightIds.has(id)) fail(`${p}.id`, 'must be unique');
    lightIds.add(id);
    if (light.type !== undefined && !['point', 'directional', 'opening'].includes(light.type as string))
      fail(`${p}.type`, 'must be point, directional or opening');
    for (const key of ['clouds', 'canopy'])
      if (light[key] !== undefined) {
        if (light.type !== 'directional') fail(p + '.' + key, 'is only valid on directional lights');
        validateCover(light[key], p + '.' + key, key === 'canopy', s.size as Size, ids);
      }
    if ((light.clouds !== undefined || light.canopy !== undefined) && ++coveredLights > 2)
      fail(p + '.clouds/canopy', 'supports at most 2 directional lights with clouds/canopy');
    if (light.shaftOpening !== undefined && light.type !== 'directional')
      fail(`${p}.shaftOpening`, 'is only valid on directional lights');
    if (light.type === 'opening') {
      if (light.instance !== undefined || light.anchor !== undefined)
        fail(p, 'opening lights use scene coordinates');
      validateOpening(light.opening, `${p}.opening`, s.size as Size);
      if (light.angle !== undefined) number(light.angle, `${p}.angle`, -3600, 3600);
      if (light.elevation !== undefined) number(light.elevation, `${p}.elevation`, 0, 90);
      if (light.side === 'front') fail(`${p}.side`, 'opening lights use back lighting');
    } else if (light.type === 'directional') {
      if (light.instance !== undefined || light.anchor !== undefined)
        fail(p, 'directional lights have no instance or anchor');
      number(light.angle, `${p}.angle`, -3600, 3600);
      number(light.elevation, `${p}.elevation`, 0, 90);
      for (const key of ['radius', 'flicker', 'effect'])
        if (light[key] !== undefined) fail(`${p}.${key}`, 'is only valid on point lights');
      if (light.side === 'front') fail(`${p}.side`, 'directional lights use back lighting');
      if (light.shafts !== undefined) number(light.shafts, `${p}.shafts`, 0, 1);
      if (light.shaftOpening !== undefined) {
        validateOpening(light.shaftOpening, `${p}.shaftOpening`, s.size as Size);
        const aperture = light.shaftOpening as Record<string, unknown>;
        if (aperture.tint !== undefined) color(aperture.tint, `${p}.shaftOpening.tint`);
      }
      if (light.cycle !== undefined && !['sun', 'moon', 'none'].includes(light.cycle as string))
        fail(`${p}.cycle`, 'must be sun, moon or none');
    } else {
      const instanceId = text(light.instance, `${p}.instance`),
        anchor = text(light.anchor, `${p}.anchor`);
      const instance =
        (instances.find((i) => (i as { id: string }).id === instanceId) as { asset: string } | undefined) ??
        fail(`${p}.instance`, `references missing instance ${instanceId}`);
      const asset = assets[instance.asset] as SpriteAsset;
      if (!asset.frames.some((f) => f.anchors && own(f.anchors, anchor)))
        fail(`${p}.anchor`, `references missing anchor ${anchor}`);
      number(light.radius, `${p}.radius`, Number.MIN_VALUE);
      for (const key of ['angle', 'elevation', 'shafts', 'cycle'])
        if (light[key] !== undefined) fail(`${p}.${key}`, 'is only valid on directional lights');
    }
    color(light.color, `${p}.color`);
    number(light.intensity, `${p}.intensity`, 0);
    number(light.softness, `${p}.softness`, 0, 1);
    bool(light.shadows, `${p}.shadows`);
    bool(light.sky, `${p}.sky`);
    bool(light.obeyDarkness, `${p}.obeyDarkness`);
    if (light.time !== undefined && !['always', 'day', 'night'].includes(light.time as string))
      fail(`${p}.time`, 'must be always, day or night');
    if (light.side !== undefined && !['front', 'back'].includes(light.side as string))
      fail(`${p}.side`, 'must be front or back');
    if (light.flicker !== undefined) number(light.flicker, `${p}.flicker`, 0, 1);
    if (light.effect !== undefined) {
      const effect = object(light.effect, `${p}.effect`);
      if (!['point', 'beam', 'foliage', 'water', 'caustics'].includes(effect.shape as string))
        fail(`${p}.effect.shape`, 'must be a supported light shape');
      for (const [key, min, max] of [
        ['angle', -3600, 3600],
        ['spread', 2, 180],
        ['aspect', 0.05, 4],
        ['speed', 0, 10],
        ['patternScale', 1, 64],
        ['pulse', 0, 1],
        ['drift', 0, 128],
      ] as const) {
        if (effect[key] !== undefined) number(effect[key], `${p}.effect.${key}`, min, max);
      }
    }
    bool(light.enabled, `${p}.enabled`);
    if (light.affects !== undefined)
      for (const target of array(light.affects, `${p}.affects`)) {
        const targetId = text(target, `${p}.affects[]`);
        if (!ids.has(targetId)) fail(`${p}.affects`, `references missing instance ${targetId}`);
      }
  }
  if (s.authoring !== undefined) {
    const authoring = object(s.authoring, 'scene.authoring');
    const records = array(authoring.lightSources, 'scene.authoring.lightSources');
    if (records.length > 256) fail('scene.authoring.lightSources', 'supports at most 256 source records');
    const sourceIds = new Set<string>(),
      sourceLights = new Set<string>();
    for (const [index, value] of records.entries()) {
      const p = `authoring.lightSources[${index}]`,
        source = object(value, p);
      const id = text(source.id, `${p}.id`);
      if (sourceIds.has(id)) fail(`${p}.id`, 'must be unique');
      sourceIds.add(id);
      const instanceId = text(source.instance, `${p}.instance`);
      const instance = instances.find((i) => (i as { id: string }).id === instanceId) as
        { asset: string } | undefined;
      if (!instance) fail(`${p}.instance`, 'references missing instance');
      const asset = assets[instance!.asset] as SpriteAsset;
      const anchorName = text(source.anchor, `${p}.anchor`);
      if (!['pending', 'kept', 'rejected'].includes(source.status as string))
        fail(`${p}.status`, 'must be pending, kept or rejected');
      const seed = integer(source.seedFrame, `${p}.seedFrame`);
      if (seed >= asset.frames.length) fail(`${p}.seedFrame`, 'must reference an existing frame');
      color(source.color, `${p}.color`);
      number(source.score, `${p}.score`, 0, 1);
      text(source.assetSignature, `${p}.assetSignature`);
      bool(source.createdLight, `${p}.createdLight`);
      if (source.previousAnchor !== undefined) text(source.previousAnchor, `${p}.previousAnchor`);
      const observations = array(source.observations, `${p}.observations`);
      if (observations.length !== asset.frames.length)
        fail(`${p}.observations`, 'must match the asset frame count');
      observations.forEach((value, frame) => {
        const o = object(value, `${p}.observations[${frame}]`);
        point(o, `${p}.observations[${frame}]`);
        if (typeof o.enabled !== 'boolean') fail(`${p}.observations[${frame}].enabled`, 'must be a boolean');
        number(o.confidence, `${p}.observations[${frame}].confidence`, 0, 1);
      });
      if (source.lightId !== undefined) text(source.lightId, `${p}.lightId`);
      if (source.status === 'kept') {
        const light = (s.lights as { id: string; instance: string; anchor: string }[]).find(
          (light) => light.id === source.lightId,
        );
        if (!light || light.instance !== instanceId || light.anchor !== anchorName)
          fail(`${p}.lightId`, 'must reference its bound light');
        if (sourceLights.has(light!.id)) fail(`${p}.lightId`, 'must have only one kept source');
        sourceLights.add(light!.id);
        observations.forEach((value, index) => {
          const observation = value as { x: number; y: number; enabled: boolean },
            anchor = asset.frames[index].anchors?.[anchorName];
          if (
            !anchor ||
            anchor.x !== observation.x ||
            anchor.y !== observation.y ||
            (anchor.enabled !== false) !== observation.enabled
          ) {
            fail(`${p}.observations[${index}]`, 'must match its saved frame anchor');
          }
        });
      }
    }
  }
  return value as Scene;
}

export function parseScene(json: string): Scene {
  return validateScene(JSON.parse(json));
}
export function stringifyScene(scene: Scene): string {
  return JSON.stringify(validateScene(scene), null, 2) + '\n';
}

/** Frame durations are milliseconds. At an exact boundary, select the next frame. */
export function frameAt(asset: SpriteAsset, ms: number, loop = true): number {
  if (!Number.isFinite(ms)) fail('time', 'must be finite');
  const duration = asset.frames.reduce((sum, frame) => sum + frame.durationMs, 0);
  if (!asset.frames.length || !Number.isFinite(duration) || duration <= 0)
    fail('asset.frames', 'must have positive finite total duration');
  const time = Math.max(0, ms);
  if (!loop && time >= duration) return asset.frames.length - 1;
  let remaining = loop ? time % duration : time;
  for (let i = 0; i < asset.frames.length; i++) {
    if (remaining < asset.frames[i].durationMs) return i;
    remaining -= asset.frames[i].durationMs;
  }
  return asset.frames.length - 1;
}

/** Pure source-to-scene transform, shared by drawing, lights and editor markers. */
export function transformPoint(point: Point, pivot: Point, position: Point, scale = 1, flipX = false): Point {
  return {
    x: position.x + (point.x - pivot.x) * scale * (flipX ? -1 : 1),
    y: position.y + (point.y - pivot.y) * scale,
  };
}

export function ambientAt(scene: Scene, hour = scene.hour): AmbientLight {
  if (!Number.isFinite(hour)) fail('hour', 'must be finite');
  const h = ((hour % 24) + 24) % 24;
  if (scene.ambient.dusk) return skyAmbient(scene.ambient, h);
  const day = Math.max(0, Math.sin(((h - 6) * Math.PI) / 12));
  const { night: n, day: d } = scene.ambient;
  const channel = (c: string, offset: number) => parseInt(c.slice(offset, offset + 2), 16);
  const hex = [1, 3, 5]
    .map((i) =>
      Math.round(channel(n.color, i) * (1 - day) + channel(d.color, i) * day)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
  return { color: '#' + hex, intensity: n.intensity * (1 - day) + d.intensity * day };
}

function lightPhase(id: string): number {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return ((hash >>> 0) / 0xffffffff) * Math.PI * 2;
}

/** A twelve-hour arc: sunrise 06, sunset 18; moonrise 18, moonset 06.
 * Authored angle/elevation are the midday reference, editable even in a cycle. */
export function directionalAt(light: import('./types.ts').SceneLight, hour: number) {
  const h = ((hour % 24) + 24) % 24;
  if (!light.cycle || light.cycle === 'none')
    return {
      angle: light.angle ?? 270,
      elevation: light.elevation ?? 45,
      intensity: light.intensity,
      color: light.color,
    };
  const phase = (h - (light.cycle === 'sun' ? 6 : 18) + 24) % 24;
  const arc = phase > 0 && phase < 12 ? Math.max(0, Math.sin((phase * Math.PI) / 12)) : 0;
  const warmth = (1 - arc) * (light.cycle === 'sun' ? 0.65 : 0.25);
  const horizon = light.cycle === 'sun' ? [255, 158, 83] : [235, 207, 170];
  const channels = [1, 3, 5].map((offset, i) =>
    Math.round(parseInt(light.color.slice(offset, offset + 2), 16) * (1 - warmth) + horizon[i] * warmth),
  );
  return {
    angle: (light.angle ?? 270) + (phase <= 12 ? phase - 6 : 6) * 15,
    elevation: Math.max(1, (light.elevation ?? 55) * arc),
    intensity: light.intensity * arc,
    color: '#' + channels.map((value) => value.toString(16).padStart(2, '0')).join(''),
  };
}

/** The same twelve-hour sine arc used by directional cycles. */
export function lightTimeWeight(time: import('./types.ts').SceneLight['time'], hour: number): number {
  if (!time || time === 'always') return 1;
  const phase = (((hour - (time === 'day' ? 6 : 18)) % 24) + 24) % 24;
  return phase > 0 && phase < 12 ? Math.sin((phase * Math.PI) / 12) : 0;
}
/** Authoring gizmos and playback must evaluate the same sky arc. */
export function directionalInScene(scene: Scene, light: import('./types.ts').SceneLight, hour: number) {
  const sharedCycle =
    scene.lights.some((source) => source.opening) ||
    scene.instances.some((instance) => instance.time && instance.time !== 'always');
  return sharedCycle && light.cycle && light.cycle !== 'none'
    ? artDirectionalAt(light, hour)
    : directionalAt(light, hour);
}

/** No image analysis or game state: replay approved JSON at a deterministic time. */
export function resolveFrame(scene: Scene, ms: number, options: { hour?: number } = {}): ResolvedFrame {
  if (!Number.isFinite(ms)) fail('time', 'must be finite');
  const hour = options.hour ?? scene.hour;
  if (!Number.isFinite(hour)) fail('hour', 'must be finite');
  const draws: ResolvedDraw[] = [];
  const weights = skyWeights(hour);
  for (const instance of scene.instances) {
    if (instance.visible === false) continue;
    const opacity = !instance.time || instance.time === 'always' ? 1 : weights[instance.time];
    if (opacity === 0) continue;
    const asset = scene.assets[instance.asset],
      scale = instance.scale ?? 1,
      flipX = instance.flipX ?? false;
    const frameIndex = frameAt(asset, ms + (instance.offsetMs ?? 0), instance.loop ?? true),
      frame = asset.frames[frameIndex];
    const anchors: Record<string, ResolvedAnchor> = Object.create(null);
    for (const [name, anchor] of Object.entries(frame.anchors ?? {})) {
      if (anchor.enabled === false) continue;
      anchors[name] = {
        ...transformPoint(anchor, asset.pivot, instance, scale, flipX),
        ...(anchor.angle === undefined
          ? {}
          : { angle: flipX ? (((180 - anchor.angle) % 360) + 360) % 360 : anchor.angle }),
        ...(anchor.order === undefined ? {} : { order: anchor.order }),
      };
    }
    // Mirroring a crop reverses its two edges around the untrimmed pivot.
    const x = flipX
      ? instance.x + (asset.pivot.x - frame.trim.x - frame.rect.width) * scale
      : instance.x + (frame.trim.x - asset.pivot.x) * scale;
    const y = instance.y + (frame.trim.y - asset.pivot.y) * scale;
    draws.push({
      instanceId: instance.id,
      assetId: instance.asset,
      frameIndex,
      image: frame.image,
      ...(frame.emissiveImage === undefined ? {} : { emissiveImage: frame.emissiveImage }),
      rect: frame.rect,
      x,
      y,
      width: frame.rect.width * scale,
      height: frame.rect.height * scale,
      scale,
      flipX,
      z: instance.z ?? 0,
      anchors,
      opacity,
      time: instance.time,
      lit: instance.lit,
      castShadow: instance.lit !== false && instance.castShadow !== false,
      groundY: instance.y + ((instance.groundY ?? asset.pivot.y) - asset.pivot.y) * scale,
      pivotX: instance.x,
    });
  }
  draws.sort((a, b) => a.z - b.z);
  const byId = new Map(draws.map((draw) => [draw.instanceId, draw]));
  const sharedSky = scene.lights.some(
    (light) => light.enabled !== false && light.opening && light.opening.followSky !== false,
  )
    ? sceneSkyLight(scene, hour)
    : null;
  const covered = scene.lights.filter(
    (light) => light.type === 'directional' && light.enabled !== false && (light.clouds || light.canopy),
  );
  const receivingFloor = scene.lights.find(
    (light) => light.enabled !== false && light.opening?.followSky !== false && light.opening?.planes.length,
  )?.opening?.planes[0]?.y;
  const skyCovers = covered.map((light) => ({
    id: light.id,
    angle: directionalInScene(scene, light, hour).angle,
    clouds: light.clouds,
    canopy: light.canopy,
    floorY: light.canopy?.floorY ?? light.shaftOpening?.planes[0]?.y ?? receivingFloor,
  }));
  const skySources = covered.length
    ? scene.lights.filter(
        (light) =>
          light.type === 'directional' &&
          light.enabled !== false &&
          (light.cycle === 'sun' || light.cycle === 'moon'),
      )
    : [];
  const skyStrengths = skySources.map(
    (light) => artDirectionalAt(light, hour).intensity * lightTimeWeight(light.time, hour),
  );
  const totalSky = skyStrengths.reduce((a, b) => a + b, 0);
  const channel = (color: string, c: number) => parseInt(color.slice(1 + c * 2, 3 + c * 2), 16) / 255;
  const evaluatedSky = skySources.map((source) => artDirectionalAt(source, hour));
  const skyChannels = [0, 1, 2].map((c) =>
    evaluatedSky.reduce((sum, source, i) => sum + channel(source.color, c) * skyStrengths[i], 0),
  );
  const weightsFor = (id?: string, override = false) =>
    skyCovers.length
      ? {
          skyCoverWeights: covered.map((source) =>
            id
              ? Number(source.id === id)
              : (skyStrengths[skySources.indexOf(source)] ?? 0) / Math.max(totalSky, 0.000001),
          ),
          ...(!id && !override
            ? {
                skyCoverColors: covered.map((source) =>
                  [0, 1, 2].map((c) => {
                    const i = skySources.indexOf(source);
                    return i < 0
                      ? 0
                      : (channel(evaluatedSky[i].color, c) * skyStrengths[i]) /
                          Math.max(skyChannels[c], 0.000001);
                  }),
                ),
              }
            : {}),
        }
      : {};
  const lights = scene.lights.flatMap<import('./types.ts').ResolvedLight>((light) => {
    if (light.enabled === false) return [];
    const schedule = lightTimeWeight(light.time, hour);
    const affects = (light.affects ?? draws.map((draw) => draw.instanceId)).filter(
      (id) => byId.has(id) && byId.get(id)!.lit !== false,
    );
    if (light.type === 'opening') {
      const evaluated = openingSky(scene, light, hour, undefined, sharedSky);
      return [
        {
          id: light.id,
          sourceInstanceId: '',
          x: 0,
          y: 0,
          radius: 1,
          softness: light.softness,
          ...evaluated,
          intensity: evaluated.intensity * schedule,
          type: 'opening' as const,
          opening: light.opening,
          ...(light.opening?.followSky !== false ? weightsFor(undefined, light.opening?.colorOverride) : {}),
          sky: true,
          obeyDarkness: light.obeyDarkness,
          shadows: light.shadows,
          shadowIntensity: evaluated.intensity * schedule,
          side: 'back' as const,
          lightingModel: true,
          affects,
        },
      ];
    }
    if (light.type === 'directional') {
      const evaluated = directionalInScene(scene, light, hour);
      evaluated.intensity *= schedule;
      const aperture =
        light.shaftOpening && evaluated.intensity > 0 && (light.shafts ?? 0) > 0
          ? [
              {
                id: `${light.id}:shafts`,
                sourceInstanceId: '',
                x: 0,
                y: 0,
                radius: 1,
                softness: light.softness,
                ...evaluated,
                color: light.shaftOpening.tint ?? evaluated.color,
                intensity: evaluated.intensity * (light.shafts ?? 0) * 6,
                type: 'opening' as const,
                ...weightsFor(light.id),
                opening: light.shaftOpening,
                side: 'back' as const,
                lightingModel: true,
                sky: true,
                affects,
              },
            ]
          : [];
      return [
        ...aperture,
        {
          id: light.id,
          sourceInstanceId: '',
          x: 0,
          y: 0,
          radius: 1,
          softness: light.softness,
          ...evaluated,
          ...weightsFor(light.id),
          type: 'directional' as const,
          shafts: light.shaftOpening ? 0 : (light.shafts ?? 0),
          side: 'back' as const,
          shadows: light.shadows === true,
          shadowIntensity: evaluated.intensity,
          lightingModel: true,
          sky: true,
          obeyDarkness: light.obeyDarkness,
          affects,
        },
      ];
    }
    const anchor = byId.get(light.instance!)?.anchors[light.anchor!];
    if (!anchor) return [];
    const phase = lightPhase(light.id),
      time = Math.max(0, ms) / 1000;
    const effect = light.effect,
      motionTime = time * (effect?.speed ?? 1),
      t = (motionTime + phase) % 4096;
    const flicker =
      1 +
      (light.flicker ?? 0) *
        (0.65 * Math.sin(motionTime * 8.1 + phase) + 0.35 * Math.sin(motionTime * 17.3 + phase * 2));
    const pulse = 1 - (effect?.pulse ?? 0) * (0.5 - 0.5 * Math.sin(t * 2.2));
    const drift = effect?.drift ?? 0,
      flipped = byId.get(light.instance!)!.flipX;
    const angle = (anchor.angle ?? (flipped ? 180 : 0)) + (flipped ? -1 : 1) * (effect?.angle ?? 0);
    return [
      {
        id: light.id,
        sourceInstanceId: light.instance!,
        x: anchor.x + drift * Math.sin(t * 0.7),
        y: anchor.y + drift * 0.6 * Math.sin(t * 1.13),
        color: light.color,
        intensity: light.intensity * schedule * flicker * pulse,
        radius: light.radius!,
        softness: light.softness,
        side: light.side ?? 'back',
        shadows: light.shadows === true,
        shadowIntensity: light.intensity * schedule,
        lightingModel:
          light.type !== undefined ||
          light.shadows !== undefined ||
          light.side !== undefined ||
          scene.post?.rim !== undefined,
        sky: light.sky,
        obeyDarkness: light.obeyDarkness,
        ...(effect ? { effect: { ...effect, angle, time: t } } : {}),
        affects,
      },
    ];
  });
  return {
    ...scene.size,
    hour: ((hour % 24) + 24) % 24,
    ambient: ambientAt(scene, hour),
    draws,
    lights,
    lightMask: scene.lightMask,
    ...(scene.relief ? { relief: resolveRelief(scene.relief, hour, scene.size) } : {}),
    timeSeconds: Math.max(0, ms) / 1000,
    ...(skyCovers.length
      ? {
          skyCovers,
          skyCoverAreaKey: skyCoverAreaKey(scene.size.width, scene.size.height, skyCovers),
          skyCoverReceiverKey: skyCoverReceiverKey(draws, skyCovers),
        }
      : {}),
  };
}
