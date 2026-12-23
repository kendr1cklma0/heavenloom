@tool
class_name HeavenloomOpenings
extends RefCounted
## Sun and moon coming in through holes in the roof and windows in the walls:
## where the light lands and how much of it bounces back up.

## One entry per opening. The texture holds their shapes, one below the other.
var list: Array[Dictionary] = []
var texture: ImageTexture
var _size := Vector2i.ZERO


func _init(scene: Dictionary) -> void:
	_size = Vector2i(scene.size.width, scene.size.height)
	for light: Dictionary in scene.lights:
		for field in ["opening", "shaftOpening"]:
			if light.get("enabled", true) and light.has(field):
				var id: String = light.id if field == "opening" else light.id + ":shafts"
				list.append(_measure(id, light[field]))
	if list.is_empty():
		return
	var image := Image.create_empty(_size.x, _size.y * list.size(), false, Image.FORMAT_RGBA8)
	image.fill(Color.BLACK)
	for slot in list.size():
		_paint(image, slot, list[slot].opening.shape.runs)
	texture = ImageTexture.create_from_image(image)


func slot_of(id: String) -> int:
	return list.find_custom(func(item: Dictionary) -> bool: return item.id == id)


func _measure(id: String, opening: Dictionary) -> Dictionary:
	var runs: Array = opening.shape.runs
	var width := _size.x
	var bounds := Rect2i()
	var area := 0.0
	var center := Vector2.ZERO
	for i in range(0, runs.size(), 2):
		var start := int(runs[i])
		for pixel in range(start, start + int(runs[i + 1])):
			var at := Vector2i(pixel % width, floori(pixel / float(width)))
			bounds = Rect2i(at, Vector2i.ONE) if area == 0.0 else bounds.merge(Rect2i(at, Vector2i.ONE))
			center += Vector2(at) + Vector2(0.5, 0.5)
			area += 1.0
	return {"id": id, "opening": opening, "bounds": Rect2(bounds), "area": area, "center": center / maxf(1.0, area)}


## Red marks the opening, green gives every pane its own brightness.
func _paint(image: Image, slot: int, runs: Array) -> void:
	var width := _size.x
	var open := {}
	for i in range(0, runs.size(), 2):
		var start := int(runs[i])
		for pixel in range(start, start + int(runs[i + 1])):
			open[pixel] = true
	var pixels := open.keys()
	pixels.sort()
	for seed_pixel: int in pixels:
		if not open[seed_pixel]:
			continue
		var product := ((seed_pixel + 17) * 1103515245) & 0xffffffff
		var color := Color8(255, (product >> 16) & 255, 0)
		var queue: Array[int] = [seed_pixel]
		open[seed_pixel] = false
		while not queue.is_empty():
			var pixel: int = queue.pop_back()
			var x := pixel % width
			image.set_pixel(x, slot * _size.y + floori(pixel / float(width)), color)
			for next: int in [pixel - 1 if x > 0 else -1, pixel + 1 if x < width - 1 else -1, pixel - width, pixel + width]:
				if open.get(next, false):
					open[next] = false
					queue.append(next)


## Changes only when the light has to be projected again.
static func key(lights: Array) -> Array:
	return lights.map(func(light: Dictionary) -> Array: return [light.id, light.angle, light.elevation, light.softness])


## Values for opening.gdshader.
func uniforms(light: Dictionary) -> Dictionary:
	var item := list[slot_of(light.id)]
	var bounds: Rect2 = item.bounds
	var projection := _projection(light)
	var planes: Array = light.opening.planes
	var landings := planes.map(func(plane: Dictionary) -> Dictionary: return _landing(plane, projection, bounds.size.y))
	var first: Dictionary = landings[0] if landings.size() > 0 else {"y": _size.y - 30.0, "depth": 0.45}
	var second: Dictionary = landings[1] if landings.size() > 1 else {"y": 0.0, "depth": 0.45}
	var window: bool = projection.window
	var glass_width := maxf(1.0, item.area / maxf(1.0, bounds.size.y))
	return {
		"slot": float(slot_of(light.id)),
		"bounds": Vector4(bounds.position.x, bounds.position.y, bounds.size.x, bounds.size.y),
		"slope": projection.slope,
		"softness": maxf(1.5, light.softness * 3.0) if window else light.softness * 2.0,
		"planes": Vector4(first.y, first.depth, second.y, second.depth),
		"plane_count": planes.size(),
		"projection": Vector4(float(window), projection.side, projection.strength,
				glass_width if window else projection.stretch),
		"wall0": _wall(landings, 0),
		"wall1": _wall(landings, 1),
	}


func _wall(landings: Array, index: int) -> Vector4:
	if index >= landings.size():
		return Vector4(0, 1, 0, 0)
	var landing: Dictionary = landings[index]
	return Vector4(landing.wall_y, landing.wall_depth, landing.wall_mix, landing.height)


static func _projection(light: Dictionary) -> Dictionary:
	var window: bool = light.opening.get("kind", "roof") == "window"
	var side := -1.0 if light.opening.get("wall", "left") == "right" else 1.0
	var cot := 1.0 / tan(deg_to_rad(clampf(light.elevation, 8.0, 89.0)))
	var angle := deg_to_rad(light.angle)
	# At 07:00 and 17:00 the shafts lean about 35 degrees.
	var roof_slope := clampf(0.82 * cos(angle) / minf(-0.2, sin(angle)), -2.5, 2.5)
	var direct := smoothstep(0.0, 1.0, roof_slope * side / 0.45)
	return {
		"window": window,
		"side": side,
		"slope": side * cot if window else roof_slope,
		"stretch": 1.0 if window else 1.0 + clampf((cot - 1.5) * 0.24, 0.0, 1.5),
		"strength": 0.6 * direct if window else 1.0,
		"cot": cot,
	}


## Low sun travels past the seam of the floor and climbs the back wall.
static func _landing(plane: Dictionary, projection: Dictionary, source_height: float) -> Dictionary:
	var travel := clampf((projection.cot - 1.5) * 18.0, 0.0, 120.0)
	var to_seam := maxf(0.0, plane.y - plane.get("wallY", plane.y))
	var lift := minf(travel, to_seam) + maxf(0.0, travel - to_seam) * 0.7 if plane.has("wallY") else 0.0
	var y: float = plane.y - lift
	var depth: float = plane.get("depth", 0.45)
	var wall_y: float = plane.get("wallY", y)
	var rise := maxf(0.0, wall_y - y)
	var wall_mix := 0.0 if projection.window else minf(1.0, rise / maxf(12.0, source_height * 0.75))
	var wall_depth := depth + (1.0 - depth) * wall_mix
	var wall_rows := minf(source_height, rise / wall_depth)
	return {
		"y": y,
		"depth": depth,
		"wall_mix": wall_mix,
		"wall_depth": wall_depth,
		"wall_y": wall_y,
		"height": wall_rows * wall_depth + maxf(0.0, source_height - wall_rows) * depth,
	}


## Soft fill around each lit patch, tinted by the paint it lands on.
## "sample" returns the painted color at a point, "landing" how much light the
## painted light mask lets through there.
func bounce(light: Dictionary, sample: Callable, landing_at: Callable) -> Array[Dictionary]:
	var result: Array[Dictionary] = []
	var amount: float = light.opening.get("bounce", 0.0)
	if amount <= 0.0 or light.intensity <= 0.0:
		return result
	var item := list[slot_of(light.id)]
	var bounds: Rect2 = item.bounds
	var from: Vector2 = item.center
	var projection := _projection(light)
	var limit := Vector2(_size)
	for plane: Dictionary in light.opening.planes:
		var landing := _landing(plane, projection, bounds.size.y)
		var middle := bounds.get_center().x
		var edge := bounds.end.x if projection.side > 0.0 else bounds.position.x
		var rows := bounds.end.y - from.y
		var wall_rows := minf(rows, maxf(0.0, landing.wall_y - landing.y) / landing.wall_depth)
		var y: float = landing.y + ((edge - from.x) * projection.side * landing.depth if projection.window
				else wall_rows * landing.wall_depth + (rows - wall_rows) * landing.depth)
		var trace_y := minf(y, landing.wall_y) if landing.wall_mix > 0.0 else float(landing.y)
		var widen: float = 1.0 if landing.wall_mix > 0.0 else projection.stretch
		var x: float = middle + (from.x - middle) * widen + projection.slope * (trace_y - from.y)
		var half := Vector2((bounds.size.x * widen + absf(projection.slope) * bounds.size.y) / 2.0,
				(bounds.size.x * landing.depth if projection.window else landing.height) / 2.0)
		var seen_x := maxf(0.0, minf(limit.x, x + half.x) - maxf(0.0, x - half.x)) / maxf(1.0, half.x * 2.0)
		var seen_y := maxf(0.0, minf(limit.y, y + half.y) - maxf(0.0, y - half.y)) / maxf(1.0, half.y * 2.0)
		var scale: float = landing.depth * absf(projection.slope) if projection.window \
				else landing.height / maxf(1.0, bounds.size.y) * widen
		var area: float = item.area * scale * seen_x * seen_y * projection.strength * (1.0 - 0.5 * landing.wall_mix)
		var at := Vector2(clampf(x, 0.5, limit.x - 0.5), clampf(y, 0.5, limit.y - 0.5))
		var offset := minf(half.x * 0.55, 40.0)
		var paint: Vector3 = (sample.call(at) + sample.call(Vector2(maxf(0.5, at.x - offset), at.y))
				+ sample.call(Vector2(minf(limit.x - 0.5, at.x + offset), at.y))) / 3.0
		var energy: float = light.intensity * amount * area / 1200.0 * landing_at.call(at, light.obeys_darkness)
		result.append({"geometry": Vector4(at.x, at.y, half.x * 0.4, half.y), "color": light.color * energy * paint})
	return result
