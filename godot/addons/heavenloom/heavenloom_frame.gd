@tool
class_name HeavenloomFrame
extends RefCounted
## Turns a Heavenloom scene.json into the draws and lights of one moment.
## Same maths as resolveFrame() in the JavaScript package, so one file looks
## the same in both.

const LIGHT_LIMIT := 16
const INSTANCE_LIMIT := 255
const SHADOW_LIMIT := 4
const SHAPES := ["point", "beam", "foliage", "water", "caustics"]


## Weights of the day, dusk and night paintings. Dawn reuses dusk.
static func sky_weights(hour: float) -> Dictionary:
	var h := fposmod(hour, 24.0)
	if h < 4.5 or h >= 19.5:
		return {"day": 0.0, "dusk": 0.0, "night": 1.0}
	var day := smoothstep(6.0, 7.5, h) - smoothstep(16.5, 18.0, h)
	var night := 1.0 - smoothstep(4.5, 6.0, h) + smoothstep(18.0, 19.5, h)
	return {"day": day, "dusk": 1.0 - day - night, "night": night}


static func resolve(scene: Dictionary, ms: float, hour: float) -> Dictionary:
	var weights := sky_weights(hour)
	var draws: Array[Dictionary] = []
	for instance: Dictionary in scene.instances:
		if not instance.get("visible", true):
			continue
		var time: String = instance.get("time", "always")
		var opacity: float = 1.0 if time == "always" else weights[time]
		if opacity == 0.0:
			continue
		draws.append(_draw(scene.assets[instance.asset], instance, ms, time, opacity, draws.size()))
	# sort_custom is not stable: scene order decides between equal z values.
	draws.sort_custom(func(a: Dictionary, b: Dictionary) -> bool:
		return a.order < b.order if a.z == b.z else a.z < b.z)
	if draws.size() > INSTANCE_LIMIT:
		push_error("Heavenloom: supports at most %d visible layers in a scene." % INSTANCE_LIMIT)
		draws.resize(INSTANCE_LIMIT)
	_crossfade(draws)
	var by_id := {}
	for i in draws.size():
		draws[i].owner = i + 1
		by_id[draws[i].id] = draws[i]
	var covers := _covers(scene, hour)
	return {
		"ambient": _ambient(scene.ambient, hour),
		"covers": covers,
		"draws": draws,
		"lights": _lights(scene, by_id, ms, hour, covers),
		"night": weights.night,
		"sky": _sky_palette(hour),
	}


static func _draw(asset: Dictionary, instance: Dictionary, ms: float, time: String, opacity: float, order: int) -> Dictionary:
	var frame := _frame_at(asset, ms + instance.get("offsetMs", 0.0), instance.get("loop", true))
	var scale: float = instance.get("scale", 1.0)
	var flip: bool = instance.get("flipX", false)
	var pivot := _point(asset.pivot)
	var at := _point(instance)
	var trim := _point(frame.trim)
	var rect := Rect2(_point(frame.rect), Vector2(frame.rect.width, frame.rect.height))
	# Mirroring a crop reverses its two edges around the untrimmed pivot.
	var x := at.x + ((pivot.x - trim.x - rect.size.x) if flip else (trim.x - pivot.x)) * scale
	var anchors := {}
	var source: Dictionary = frame.get("anchors", {})
	for name: String in source:
		var anchor: Dictionary = source[name]
		if not anchor.get("enabled", true):
			continue
		var offset := (_point(anchor) - pivot) * scale
		var resolved := {"at": at + Vector2(-offset.x if flip else offset.x, offset.y)}
		if anchor.has("angle"):
			resolved.angle = fposmod(180.0 - anchor.angle, 360.0) if flip else anchor.angle
		anchors[name] = resolved
	var lit: bool = instance.get("lit", true)
	return {
		"id": instance.id,
		"image": frame.image,
		"emissive": frame.get("emissiveImage", ""),
		"region": rect,
		"rect": Rect2(x, at.y + (trim.y - pivot.y) * scale, rect.size.x * scale, rect.size.y * scale),
		"scale": scale,
		"flip": flip,
		"z": instance.get("z", 0.0),
		"order": order,
		"anchors": anchors,
		"opacity": opacity,
		"blend": opacity,
		"time": time,
		"lit": lit,
		"casts": lit and instance.get("castShadow", true),
		"ground_y": at.y + (instance.get("groundY", pivot.y) - pivot.y) * scale,
		"pivot_x": at.x,
	}


static func _frame_at(asset: Dictionary, ms: float, loop: bool) -> Dictionary:
	var frames: Array = asset.frames
	var duration := 0.0
	for frame: Dictionary in frames:
		duration += frame.durationMs
	var time := maxf(0.0, ms)
	if not loop and time >= duration:
		return frames[-1]
	var remaining := fmod(time, duration) if loop else time
	for frame: Dictionary in frames:
		if remaining < frame.durationMs:
			return frame
		remaining -= frame.durationMs
	return frames[-1]


## Paintings of the same place at different hours fade into each other without
## the dark dip of two half transparent layers.
static func _crossfade(draws: Array[Dictionary]) -> void:
	var start := 0
	while start < draws.size():
		var first := draws[start]
		if first.time == "always":
			start += 1
			continue
		var times := [first.time]
		var end := start + 1
		while end < draws.size():
			var next := draws[end]
			if next.time == "always" or times.has(next.time) or next.rect != first.rect:
				break
			times.append(next.time)
			end += 1
		var front := 0.0
		for i in range(end - 1, start - 1, -1):
			var weight: float = draws[i].opacity
			draws[i].blend = minf(1.0, weight / maxf(0.00000001, maxf(weight, 1.0 - front)))
			front += weight
		start = end


## With painted skies or openings, sun and moon keep to the hours of the paintings.
static func _shares_cycle(scene: Dictionary) -> bool:
	return scene.lights.any(func(light: Dictionary) -> bool: return light.has("opening")) \
			or scene.instances.any(func(instance: Dictionary) -> bool: return instance.get("time", "always") != "always")


static func _lights(scene: Dictionary, by_id: Dictionary, ms: float, hour: float, covers: Array) -> Array[Dictionary]:
	var shared_cycle := _shares_cycle(scene)
	var sky := _sky_light(scene, hour)
	var lights: Array[Dictionary] = []
	for light: Dictionary in scene.lights:
		if not light.get("enabled", true):
			continue
		var affects: Array[int] = []
		for id: String in light.get("affects", by_id.keys()):
			if by_id.has(id) and by_id[id].lit:
				affects.append(by_id[id].owner - 1)
		var schedule := _time_weight(light.get("time", "always"), hour)
		var resolved := {
			"id": light.id,
			"directional": false,
			"at": Vector2.ZERO,
			"radius": 1.0,
			"softness": light.softness,
			"affects": affects,
			"shadows": light.get("shadows", false),
			"front": light.get("side", "back") == "front",
			"shafts": 0.0,
			"effect": {},
			"angle": 0.0,
			"elevation": 45.0,
			"modern": true,
			"sky": light.get("sky", false),
			"obeys_darkness": light.get("obeyDarkness", false),
			"opening": {},
			"covers": [],
		}
		match light.get("type", "point"):
			"directional":
				resolved.merge(_directional(light, hour, shared_cycle), true)
				resolved.intensity *= schedule
				resolved.shadow_intensity = resolved.intensity
				resolved.directional = true
				resolved.front = false
				resolved.sky = true
				resolved.shafts = light.get("shafts", 0.0)
				resolved.covers = covers.map(func(cover: Dictionary) -> Vector4:
					return Vector4.ONE if cover.id == light.id else Vector4.ZERO)
				if light.has("shaftOpening"):
					if resolved.intensity > 0.0 and resolved.shafts > 0.0:
						lights.append(_shafts(resolved, light.shaftOpening))
					resolved.shafts = 0.0
			"opening":
				resolved.merge(_opening(light, sky), true)
				resolved.intensity *= schedule
				resolved.shadow_intensity = resolved.intensity
				resolved.directional = true
				resolved.front = false
				resolved.sky = true
				resolved.opening = light.opening
				if light.opening.get("followSky", true):
					var tinted: bool = light.opening.get("colorOverride", false)
					resolved.covers = covers.map(func(cover: Dictionary) -> Vector4:
						return Vector4.ONE * cover.share.w if tinted else cover.share)
			"point":
				if not by_id.has(light.instance) or not by_id[light.instance].anchors.has(light.anchor):
					continue
				_point_light(resolved, light, by_id[light.instance], ms, schedule)
				resolved.modern = light.has("type") or light.has("shadows") or light.has("side") \
						or scene.get("post", {}).has("rim")
			_:
				continue
		lights.append(resolved)
	return lights


## Clouds and leaves in front of a sun or moon. "share" is how much of the light
## in the whole sky comes from that source: red, green, blue and overall.
static func _covers(scene: Dictionary, hour: float) -> Array[Dictionary]:
	var covers: Array[Dictionary] = []
	var sources := HeavenloomSkyCover.sources(scene)
	if sources.is_empty():
		return covers
	var total := Vector4.ZERO
	var by_source := {}
	for light: Dictionary in scene.lights:
		if light.get("type", "point") == "directional" and light.get("enabled", true) and light.get("cycle", "none") != "none":
			var value := _directional(light, hour, true)
			var strength: float = value.intensity * _time_weight(light.get("time", "always"), hour)
			by_source[light.id] = Vector4(value.color.x, value.color.y, value.color.z, 1.0) * strength
			total += by_source[light.id]
	var floor_y := -1.0
	for light: Dictionary in scene.lights:
		if light.get("enabled", true) and light.has("opening") and light.opening.get("followSky", true) \
				and not light.opening.planes.is_empty():
			floor_y = light.opening.planes[0].y
			break
	for light: Dictionary in sources:
		var shaft_planes: Array = light.get("shaftOpening", {}).get("planes", [])
		var ground: float = floor_y if shaft_planes.is_empty() else shaft_planes[0].y
		var canopy: Dictionary = light.get("canopy", {})
		covers.append({
			"id": light.id,
			"angle": _directional(light, hour, _shares_cycle(scene)).angle,
			"clouds": light.get("clouds", {}),
			"canopy": canopy,
			"floor_y": canopy.get("floorY", ground),
			"share": by_source.get(light.id, Vector4.ZERO) / total.max(Vector4.ONE * 0.000001),
		})
	return covers


static func _point_light(resolved: Dictionary, light: Dictionary, draw: Dictionary, ms: float, schedule: float) -> void:
	var anchor: Dictionary = draw.anchors[light.anchor]
	var effect: Dictionary = light.get("effect", {})
	var phase := _phase(light.id)
	var motion: float = maxf(0.0, ms) / 1000.0 * effect.get("speed", 1.0)
	var t := fmod(motion + phase, 4096.0)
	var flicker: float = 1.0 + light.get("flicker", 0.0) \
			* (0.65 * sin(motion * 8.1 + phase) + 0.35 * sin(motion * 17.3 + phase * 2.0))
	var pulse: float = 1.0 - effect.get("pulse", 0.0) * (0.5 - 0.5 * sin(t * 2.2))
	var drift: float = effect.get("drift", 0.0)
	resolved.at = anchor.at + Vector2(drift * sin(t * 0.7), drift * 0.6 * sin(t * 1.13))
	resolved.color = _rgb(light.color)
	resolved.intensity = light.intensity * schedule * flicker * pulse
	resolved.shadow_intensity = light.intensity * schedule
	resolved.radius = light.radius
	if not effect.is_empty():
		resolved.effect = effect.duplicate()
		resolved.effect.time = t
		resolved.effect.angle = anchor.get("angle", 180.0 if draw.flip else 0.0) \
				+ (-1.0 if draw.flip else 1.0) * effect.get("angle", 0.0)


## Shafts of a directional light that enter through one opening.
static func _shafts(light: Dictionary, opening: Dictionary) -> Dictionary:
	var shafts := light.duplicate()
	shafts.merge({
		"id": light.id + ":shafts",
		"color": _rgb(opening.tint) if opening.has("tint") else light.color,
		"intensity": light.intensity * light.shafts * 6.0,
		"shafts": 0.0,
		"shadows": false,
		"obeys_darkness": false,
		"opening": opening,
	}, true)
	return shafts


static func _opening(light: Dictionary, sky: Dictionary) -> Dictionary:
	var color := _rgb(light.color)
	if not light.opening.get("followSky", true):
		return {"angle": light.get("angle", 270.0), "elevation": light.get("elevation", 45.0),
				"intensity": light.intensity, "color": color}
	if sky.is_empty():
		return {"angle": light.get("angle", 270.0), "elevation": 1.0, "intensity": 0.0, "color": color}
	return {
		"angle": light.get("angle", sky.angle),
		"elevation": sky.elevation,
		"intensity": light.intensity * sky.intensity,
		"color": color if light.opening.get("colorOverride", false) else sky.color,
	}


## The sun and moon of the scene as one light, for openings that follow them.
static func _sky_light(scene: Dictionary, hour: float) -> Dictionary:
	var sources: Array = scene.lights.filter(func(light: Dictionary) -> bool:
		return light.get("type", "point") == "directional" and light.get("cycle", "none") != "none")
	if sources.is_empty():
		sources = [
			{"cycle": "sun", "color": "#ffe0a0", "intensity": 1.0},
			{"cycle": "moon", "color": "#aac8ff", "intensity": 0.3},
		]
	var angles := {}
	var total := 0.0
	var color := Vector3.ZERO
	var elevation := 0.0
	var weighted := {"sun": Vector2.ZERO, "moon": Vector2.ZERO}
	for source: Dictionary in sources:
		if not source.get("enabled", true):
			continue
		var value := _directional(source, hour, true)
		var intensity: float = value.intensity * _time_weight(source.get("time", "always"), hour)
		if not angles.has(source.cycle):
			angles[source.cycle] = value.angle
		total += intensity
		color += value.color * intensity
		elevation += value.elevation * intensity
		weighted[source.cycle] += Vector2(value.angle * intensity, intensity)
	if total <= 0.0:
		return {}
	var angle := 270.0
	if angles.size() == 2:
		angle = _sky_direction(hour, angles.sun, angles.moon)
	else:
		var group: Vector2 = weighted[angles.keys()[0]]
		angle = group.x / group.y
	return {"angle": angle, "elevation": elevation / total, "intensity": total, "color": _round_color(color / total)}


## The setting sun hands over to the moon slowly, so the light never whips around.
static func _sky_direction(hour: float, sun: float, moon: float) -> float:
	var h := fposmod(hour, 24.0)
	if h >= 4.5 and h <= 6.5:
		return lerpf(moon, sun, smoothstep(4.5, 6.5, h))
	if h >= 17.5 and h <= 19.5:
		return lerpf(sun, moon, smoothstep(17.5, 19.5, h))
	return sun if h > 6.5 and h < 17.5 else moon


## Color of the sky seen through an opening, and how many stars.
static func _sky_palette(hour: float) -> Dictionary:
	var cycle := sky_cycle(hour)
	var day := clampf(cycle.sun / 0.85, 0.0, 1.0)
	var daylight := Vector3(0.3, 0.55, 0.96).lerp(Vector3(1.0, 0.604, 0.29), cycle.warmth)
	return {"color": Vector3(0.018, 0.035, 0.11).lerp(daylight, day),
			"stars": (1.0 - day) * clampf(cycle.moon + cycle.twilight, 0.0, 1.0)}


## How strong sun, moon and twilight are, and how warm the sun looks.
static func sky_cycle(hour: float) -> Dictionary:
	var h := fposmod(hour, 24.0)
	var night := h + 24.0 if h < 12.0 else h
	var sun := smoothstep(5.5, 6.5, h) * (1.0 - smoothstep(17.5, 18.5, h)) \
			* (0.85 + 0.15 * maxf(0.0, sin((h - 6.0) * PI / 12.0)))
	var moon := smoothstep(18.5, 19.5, night) * (1.0 - smoothstep(28.5, 29.5, night)) \
			* (0.65 + 0.35 * maxf(0.0, sin((night - 18.0) * PI / 12.0)))
	var transition := maxf(smoothstep(4.5, 5.25, h) * (1.0 - smoothstep(6.5, 7.0, h)),
			smoothstep(17.0, 17.5, h) * (1.0 - smoothstep(19.5, 20.0, h)))
	return {"sun": sun, "moon": moon, "twilight": 0.25 * transition * (1.0 - maxf(sun, moon)),
			"warmth": smoothstep(3.5, 5.5, absf(h - 12.0))}


static func _directional(light: Dictionary, hour: float, shared_cycle: bool) -> Dictionary:
	var cycle: String = light.get("cycle", "none")
	var color := _rgb(light.color)
	if cycle == "none":
		return {"angle": light.get("angle", 270.0), "elevation": light.get("elevation", 45.0),
				"intensity": light.intensity, "color": color}
	var sun := cycle == "sun"
	var h := fposmod(hour, 24.0)
	if not shared_cycle:
		var phase := fposmod(h - (6.0 if sun else 18.0), 24.0)
		var arc := maxf(0.0, sin(phase * PI / 12.0)) if phase > 0.0 and phase < 12.0 else 0.0
		var horizon := Vector3(255, 158, 83) / 255.0 if sun else Vector3(235, 207, 170) / 255.0
		return {
			"angle": light.get("angle", 270.0) + (phase - 6.0 if phase <= 12.0 else 6.0) * 15.0,
			"elevation": maxf(1.0, light.get("elevation", 55.0) * arc),
			"intensity": light.intensity * arc,
			"color": _mix(color, horizon, (1.0 - arc) * (0.65 if sun else 0.25)),
		}
	var weights := sky_cycle(h)
	var arc_phase := h - 12.0 if sun else (h if h < 12.0 else h - 24.0)
	return {
		"angle": light.get("angle", 270.0) + 42.0 * sin(arc_phase * PI / 12.0),
		"elevation": maxf(8.0, light.get("elevation", 45.0) * maxf(0.15, cos(arc_phase * PI / 12.0))),
		"intensity": light.intensity * (weights.sun if sun else weights.moon + weights.twilight),
		"color": _mix(color, _rgb("#ff9a4a"), weights.warmth) if sun else color,
	}


static func _time_weight(time: String, hour: float) -> float:
	if time == "always":
		return 1.0
	var phase := fposmod(hour - (6.0 if time == "day" else 18.0), 24.0)
	return sin(phase * PI / 12.0) if phase > 0.0 and phase < 12.0 else 0.0


## A tint that may change with the hour, such as post.shadowTint.
static func tint(post: Dictionary, name: String, hour: float) -> Vector3:
	var day := _rgb(post.get(name, "#ffffff"))
	if not post.has(name + "Dusk") and not post.has(name + "Night"):
		return day
	var weights := sky_weights(hour)
	return _round_color(day * weights.day + _rgb(post.get(name + "Dusk", post.get(name, "#ffffff"))) * weights.dusk
			+ _rgb(post.get(name + "Night", post.get(name, "#ffffff"))) * weights.night)


static func _ambient(ambient: Dictionary, hour: float) -> Vector3:
	var day := _rgb(ambient.day.color)
	var night := _rgb(ambient.night.color)
	if not ambient.has("dusk"):
		var height := maxf(0.0, sin((fposmod(hour, 24.0) - 6.0) * PI / 12.0))
		return _mix(night, day, height) * lerpf(ambient.night.intensity, ambient.day.intensity, height)
	var weights := sky_weights(hour)
	var color: Vector3 = day * weights.day + _rgb(ambient.dusk.color) * weights.dusk + night * weights.night
	return _round_color(color) * (ambient.day.intensity * weights.day
			+ ambient.dusk.intensity * weights.dusk + ambient.night.intensity * weights.night)


## Every light gets its own rhythm from its id (FNV-1a).
static func _phase(id: String) -> float:
	var value := 2166136261
	for i in id.length():
		value = ((value ^ id.unicode_at(i)) * 16777619) & 0xffffffff
	return value / 4294967295.0 * TAU


static func _point(value: Dictionary) -> Vector2:
	return Vector2(value.x, value.y)


static func _rgb(html: String) -> Vector3:
	var value := html.substr(1).hex_to_int()
	return Vector3((value >> 16) & 255, (value >> 8) & 255, value & 255) / 255.0


static func _mix(a: Vector3, b: Vector3, t: float) -> Vector3:
	return _round_color(a * (1.0 - t) + b * t)


## The JavaScript package passes mixed colors on as #rrggbb.
static func _round_color(color: Vector3) -> Vector3:
	return (color * 255.0).round() / 255.0
