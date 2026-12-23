@tool
class_name HeavenloomSkyCover
extends RefCounted
## Clouds that drift past the sun, and sunlight that falls through leaves.
## A sun or moon opts in with "clouds" or "canopy" in the scene file.

const LIMIT := 2


## The lights of a scene that carry clouds or leaves.
static func sources(scene: Dictionary) -> Array:
	var found: Array = scene.lights.filter(func(light: Dictionary) -> bool:
		return light.get("type", "point") == "directional" and light.get("enabled", true) \
				and (light.has("clouds") or light.has("canopy")))
	if found.size() > LIMIT:
		push_error("Heavenloom: supports at most %d lights with clouds or canopy." % LIMIT)
	return found.slice(0, LIMIT)


## The painted areas below the leaves, one below the other. Each ends with a row
## that marks every column it touches. Null when no area is painted.
static func area_texture(scene: Dictionary) -> ImageTexture:
	var width := int(scene.size.width)
	var height := int(scene.size.height)
	var covers := sources(scene)
	var painted := false
	var pixels := PackedByteArray()
	pixels.resize(width * (height + 1) * maxi(1, covers.size()))
	for slot in covers.size():
		var canopy: Dictionary = covers[slot].get("canopy", {})
		if not canopy.has("area"):
			continue
		painted = true
		var first := slot * width * (height + 1)
		var runs: Array = canopy.area.runs
		for i in range(0, runs.size(), 2):
			var start := int(runs[i])
			for pixel in range(start, start + int(runs[i + 1])):
				pixels[first + pixel] = 255
				pixels[first + width * height + pixel % width] = 255
	if not painted:
		return null
	return ImageTexture.create_from_image(Image.create_from_data(width, height * covers.size() + covers.size(),
			false, Image.FORMAT_R8, pixels))


## Values for sky_cover.gdshaderinc that do not depend on a light.
static func uniforms(covers: Array, draws: Array, ms: float) -> Dictionary:
	var time := maxf(0.0, ms) / 1000.0
	var values := {"cover_owners": PackedVector4Array()}
	values.cover_owners.resize(LIMIT * 8)
	for field: String in ["cloud_shape", "cloud_motion", "canopy_shape", "canopy_motion", "cover_geometry", "canopy_style"]:
		values[field] = PackedVector4Array([Vector4.ZERO, Vector4.ZERO])
	for slot in covers.size():
		var clouds: Dictionary = covers[slot].clouds
		var canopy: Dictionary = covers[slot].canopy
		var speed: float = clouds.get("speed", 0.0)
		var sway: float = canopy.get("sway", 1.0)
		var pace: float = time * canopy.get("swaySpeed", 0.16) * TAU
		var angle := deg_to_rad(covers[slot].angle)
		values.cloud_shape[slot] = Vector4(clouds.get("scale", 1.0), clouds.get("coverage", 0.0),
				clouds.get("bands", 0.0), clouds.get("strength", 0.7))
		values.cloud_motion[slot] = Vector4(time * speed,
				time * absf(speed) / maxf(1.0, clouds.get("scale", 1.0)) * 0.08,
				clouds.get("height", 80.0), clouds.get("seed", 0.0))
		values.canopy_shape[slot] = Vector4(canopy.get("scale", 1.0), canopy.get("openness", 1.0),
				canopy.get("bands", 4.0), canopy.get("strength", 0.7))
		values.canopy_motion[slot] = Vector4(sin(pace) * sway, (cos(pace) - 1.0) * sway * 0.35,
				canopy.get("height", 16.0), canopy.get("seed", 1.0))
		values.cover_geometry[slot] = Vector4(clampf(0.82 * cos(angle) / minf(-0.2, sin(angle)), -2.5, 2.5),
				float(canopy.has("area")), clouds.get("shafts", 0.0), canopy.get("shafts", 0.0))
		values.canopy_style[slot] = Vector4(covers[slot].floor_y, pace * 2.0, canopy.get("shimmer", 0.55),
				canopy.get("spotGain", 14.0))
		_mark_owners(values.cover_owners, slot * 8, clouds, draws)
		_mark_owners(values.cover_owners, slot * 8 + 4, canopy, draws)
	return values


## Bit 0 stands for empty space, bit 1 for the first layer. Without "affects"
## everything receives the cover.
static func _mark_owners(words: PackedVector4Array, first: int, cover: Dictionary, draws: Array) -> void:
	if not cover.has("affects"):
		for i in 4:
			words[first + i] = Vector4.ONE * 65535.0
		return
	for item: Dictionary in draws:
		if cover.affects.has(item.id):
			words[first + (item.owner >> 6)][(item.owner >> 4) & 3] += float(1 << (item.owner & 15))
