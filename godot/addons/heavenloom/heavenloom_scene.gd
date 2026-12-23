@tool
class_name HeavenloomScene
extends Node2D
## Draws a Heavenloom scene.json, lit, inside a Godot game.
##
## One unit is one scene pixel, so scale this node to zoom the art. Nodes you
## add as children are drawn on top, without lighting, in the same coordinates.

const MASK := preload("mask.gdshader")
const GROUND_SHADOW := preload("ground_shadow.gdshader")
const FRONT_SHADOW := preload("front_shadow.gdshader")
const OPENING := preload("opening.gdshader")
const RELIEF := preload("relief.gdshader")
## Only the features a scene uses are part of its shader.
const LIGHTING := preload("lighting.gdshader")
const LIGHTING_ROOMS := preload("lighting_rooms.gdshader")
const LIGHTING_SKY := preload("lighting_sky.gdshader")
const LIGHTING_ROOMS_SKY := preload("lighting_rooms_sky.gdshader")

## A scene.json with its PNGs next to it. Setting it opens the scene.
@export_file("*.json") var scene_file := "":
	set(value):
		scene_file = value
		if is_node_ready():
			_open()
## Hour of the day, 0 to 24. Below 0 uses the hour saved in the scene file.
@export_range(-1.0, 24.0, 0.01) var hour := -1.0
## Turn off to stop animations, flicker and dust.
@export var playing := true

var time_ms := 0.0
var size := Vector2.ZERO
var frame := {}

var _scene := {}
var _instances := {}
var _textures := {}
var _albedo: SubViewport
var _mask: SubViewport
var _casters: SubViewport
var _shadows: SubViewport
var _output: Sprite2D
var _layers := {}
var _quads: Array[Sprite2D] = []
var _white: ImageTexture
var _rooms := false
var _openings: HeavenloomOpenings
var _opening_view: SubViewport
var _opening_quads: Array[Sprite2D] = []
var _opening_key := []
var _pixels := {}
var _relief: SubViewport
var _relief_material: ShaderMaterial
var _relief_key := []
var _covered := false


func _ready() -> void:
	if scene_file != "":
		_open()


func _process(delta: float) -> void:
	if playing and not Engine.is_editor_hint():
		time_ms += delta * 1000.0
	if not _scene.is_empty():
		refresh()


## The hour in use, also when it comes from the scene file.
func current_hour() -> float:
	return hour if hour >= 0.0 else _scene.get("hour", 12.0)


func _open() -> void:
	_clear()
	if scene_file == "":
		return
	var file := load(scene_file) as JSON
	if file == null or not file.data is Dictionary or file.data.get("heavenloom") != 1.0:
		push_error("Heavenloom: %s is not a Heavenloom scene, version 1." % scene_file)
		return
	_scene = file.data.duplicate(true)
	size = Vector2(_scene.size.width, _scene.size.height)
	for instance: Dictionary in _scene.instances:
		_instances[instance.id] = instance
	_openings = HeavenloomOpenings.new(_scene)
	_covered = not HeavenloomSkyCover.sources(_scene).is_empty()
	_rooms = _scene.has("lightMask") or not _openings.list.is_empty() or _is_graded()
	_build()
	refresh()


## Moves an instance. Pass the floor below it while it jumps, so that the
## shadow stays on the ground.
func place(id: String, at: Vector2, flip := false, floor_y := NAN) -> void:
	var instance: Dictionary = _instances[id]
	var pivot: float = _scene.assets[instance.asset].pivot.y
	instance.x = at.x
	instance.y = at.y
	instance.flipX = flip
	instance.groundY = pivot if is_nan(floor_y) else pivot + (floor_y - at.y) / instance.get("scale", 1.0)


## Switches an instance to another asset of the scene, such as "hero-walk",
## starting at its first frame. Does nothing while that asset is playing.
func play(id: String, asset: String) -> void:
	var instance: Dictionary = _instances[id]
	if instance.asset != asset:
		instance.asset = asset
		instance.offsetMs = -time_ms


func instance_position(id: String) -> Vector2:
	return Vector2(_instances[id].x, _instances[id].y)


## Applies the current time, hour and positions. Runs every frame by itself.
func refresh() -> void:
	frame = HeavenloomFrame.resolve(_scene, time_ms, current_hour())
	var post: Dictionary = _scene.get("post", {})
	_update_layers()
	if _relief:
		_update_relief()
	_update_openings()
	_update_lights(post, _update_shadows(post))
	if _rooms:
		_update_rooms(post)
	if _covered:
		_update_sky_cover()


func _clear() -> void:
	for child: Node in [_albedo, _relief, _shadows, _output, _opening_view]:
		if child:
			child.queue_free()
	_albedo = null
	_relief = null
	_relief_material = null
	_relief_key = []
	_shadows = null
	_output = null
	_opening_view = null
	_scene = {}
	frame = {}
	_instances.clear()
	_layers.clear()
	_quads.clear()
	_textures.clear()
	_pixels.clear()
	_opening_quads.clear()
	_opening_key = []


func _build() -> void:
	var dot := Image.create_empty(1, 1, false, Image.FORMAT_RGBA8)
	dot.fill(Color.WHITE)
	_white = ImageTexture.create_from_image(dot)
	_albedo = _viewport(size)
	_shadows = _viewport(size * 2.0)
	_mask = _viewport(size)
	_casters = _viewport(size)
	# Godot draws nested viewports first, so shadows always see this frame's mask.
	_shadows.add_child(_mask)
	_shadows.add_child(_casters)
	_shadows.add_child(_quad(null, Rect2(Vector2.ZERO, size * 2.0)))
	add_child(_shadows)
	if _scene.has("relief"):
		_build_relief()
	else:
		add_child(_albedo)
	var mat := ShaderMaterial.new()
	if _covered:
		mat.shader = LIGHTING_ROOMS_SKY if _rooms else LIGHTING_SKY
		mat.set_shader_parameter("canopy_area", HeavenloomSkyCover.area_texture(_scene))
	else:
		mat.shader = LIGHTING_ROOMS if _rooms else LIGHTING
	mat.set_shader_parameter("albedo", (_relief if _relief else _albedo).get_texture())
	mat.set_shader_parameter("mask", _mask.get_texture())
	mat.set_shader_parameter("shadow_map", _shadows.get_texture())
	mat.set_shader_parameter("scene_size", size)
	if not _openings.list.is_empty():
		_build_openings()
		mat.set_shader_parameter("opening_map", _opening_view.get_texture())
	_output = _quad(mat, Rect2(Vector2.ZERO, size))
	add_child(_output)
	move_child(_output, 0)


func _build_relief() -> void:
	_relief = _viewport(size)
	_relief.add_child(_albedo)
	_relief_material = ShaderMaterial.new()
	_relief_material.shader = RELIEF
	_relief_material.set_shader_parameter("albedo", _albedo.get_texture())
	_relief_material.set_shader_parameter("relief", _texture(_scene.relief.image))
	_relief_material.set_shader_parameter("scene_size", size)
	_relief.add_child(_quad(_relief_material, Rect2(Vector2.ZERO, size)))
	add_child(_relief)


func _build_openings() -> void:
	_opening_view = _viewport(Vector2(size.x, size.y * _openings.list.size()))
	add_child(_opening_view)
	for slot in _openings.list.size():
		var mat := ShaderMaterial.new()
		mat.shader = OPENING
		mat.set_shader_parameter("source", _openings.texture)
		mat.set_shader_parameter("scene_size", size)
		_opening_quads.append(_quad(mat, Rect2(Vector2(0, slot * size.y), size)))
		_opening_view.add_child(_opening_quads[slot])


func _viewport(pixels: Vector2) -> SubViewport:
	var viewport := SubViewport.new()
	viewport.size = Vector2i(pixels)
	viewport.disable_3d = true
	viewport.transparent_bg = true
	viewport.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	viewport.canvas_item_default_texture_filter = Viewport.DEFAULT_CANVAS_ITEM_TEXTURE_FILTER_NEAREST
	return viewport


func _quad(mat: Material, rect: Rect2) -> Sprite2D:
	var sprite := Sprite2D.new()
	sprite.texture = _white
	sprite.centered = false
	sprite.position = rect.position
	sprite.scale = rect.size
	sprite.material = mat
	return sprite


func _texture(image: String) -> Texture2D:
	if not _textures.has(image):
		_textures[image] = load(scene_file.get_base_dir().path_join(image + ".png"))
	return _textures[image]


## Projects the openings again, only when the sun or moon has moved.
func _update_openings() -> void:
	if _openings.list.is_empty():
		return
	var lights: Array = frame.lights.filter(func(light: Dictionary) -> bool: return not light.opening.is_empty())
	var key := HeavenloomOpenings.key(lights)
	if key == _opening_key:
		return
	_opening_key = key
	for light: Dictionary in lights:
		var values := _openings.uniforms(light)
		var mat: ShaderMaterial = _opening_quads[int(values.slot)].material
		for field: String in values:
			mat.set_shader_parameter(field, values[field])
	_opening_view.render_target_update_mode = SubViewport.UPDATE_ONCE


## Lights the painting again, only when the hour or a layer has changed.
func _update_relief() -> void:
	var values := HeavenloomRelief.uniforms(_scene.relief, current_hour(), size)
	var key := [values]
	for item: Dictionary in frame.draws:
		key.append([item.image, item.region, item.rect, item.flip, item.blend])
	if key == _relief_key:
		return
	_relief_key = key
	for field: String in values:
		_relief_material.set_shader_parameter(field, values[field])
	_relief.render_target_update_mode = SubViewport.UPDATE_ONCE


func _update_layers() -> void:
	for id: String in _layers:
		for sprite: Sprite2D in _layers[id]:
			sprite.visible = false
	for item: Dictionary in frame.draws:
		if not _layers.has(item.id):
			_layers[item.id] = [_layer(_albedo), _layer(_mask), _layer(_casters)]
		var sprites: Array = _layers[item.id]
		for sprite: Sprite2D in sprites:
			sprite.visible = true
			sprite.texture = _texture(item.image)
			sprite.region_rect = item.region
			sprite.position = item.rect.position
			sprite.scale = Vector2.ONE * item.scale
			sprite.flip_h = item.flip
			sprite.z_index = item.owner
		sprites[0].self_modulate.a = item.blend
		sprites[2].visible = item.casts
		for i in [1, 2]:
			if not sprites[i].material:
				sprites[i].material = ShaderMaterial.new()
				sprites[i].material.shader = MASK
			var mat: ShaderMaterial = sprites[i].material
			mat.set_shader_parameter("emission", _texture(item.emissive if item.emissive else item.image))
			mat.set_shader_parameter("emissive", 1.0 if item.emissive else 0.0)
			mat.set_shader_parameter("layer_owner", float(item.owner) if item.lit else 0.0)
			mat.set_shader_parameter("caster", 1.0 if item.casts else 0.0)
			mat.set_shader_parameter("coverage", item.opacity)


func _layer(viewport: SubViewport) -> Sprite2D:
	var sprite := Sprite2D.new()
	sprite.centered = false
	sprite.region_enabled = true
	viewport.add_child(sprite)
	return sprite


## Returns the shadow tile of each light id.
func _update_shadows(post: Dictionary) -> Dictionary:
	var strength: float = post.get("shadowStrength", 0.72)
	var softness: float = post.get("shadowSoftness", 0.4)
	for quad in _quads:
		quad.visible = false
	var used := 0
	var tiles := {}
	for light in _shadow_lights():
		var tile := tiles.size()
		tiles[light.id] = tile
		var origin := Vector2(tile % 2, floori(tile / 2.0)) * size
		var blur: float = (softness + light.softness) * 2.0
		var toward := Vector2.from_angle(deg_to_rad(light.angle)) if light.directional else Vector2.ZERO
		if light.front or light.shafts > 0.0:
			var mat := _shadow_quad(used, FRONT_SHADOW, Rect2(origin, size))
			used += 1
			mat.set_shader_parameter("casters", _casters.get_texture())
			mat.set_shader_parameter("light_at", light.at)
			mat.set_shader_parameter("toward", toward)
			mat.set_shader_parameter("strength", light.shafts * 0.35 if light.directional else strength)
			mat.set_shader_parameter("softness", blur * 2.0)
		if light.front or not light.shadows:
			continue
		for item: Dictionary in frame.draws:
			if not item.casts:
				continue
			var projection := _projection(item, light)
			var area := _shadow_area(item, projection, blur)
			if not area.has_area():
				continue
			var mat := _shadow_quad(used, GROUND_SHADOW, Rect2(origin + area.position, area.size))
			used += 1
			mat.set_shader_parameter("source", _texture(item.image))
			mat.set_shader_parameter("area", _vector4(area))
			mat.set_shader_parameter("sprite", _vector4(item.rect))
			mat.set_shader_parameter("crop", _vector4(item.region))
			mat.set_shader_parameter("flipped", 1.0 if item.flip else 0.0)
			mat.set_shader_parameter("layer_owner", float(item.owner))
			mat.set_shader_parameter("ground_y", item.ground_y)
			mat.set_shader_parameter("projection", projection)
			mat.set_shader_parameter("strength", strength * item.opacity)
			mat.set_shader_parameter("softness", blur)
	return tiles


## The strongest lights keep their shadows; shafts may use what is left.
func _shadow_lights() -> Array:
	var shadowed: Array = frame.lights.filter(func(light: Dictionary) -> bool:
		return light.shadows and light.shadow_intensity > 0.0 and not light.affects.is_empty())
	var shafts: Array = frame.lights.filter(func(light: Dictionary) -> bool:
		return not light.shadows and light.shafts > 0.0 and light.intensity > 0.0 and not light.affects.is_empty())
	for list: Array in [shadowed, shafts]:
		var order := list.duplicate()
		list.sort_custom(func(a: Dictionary, b: Dictionary) -> bool:
			return order.find(a) < order.find(b) if a.shadow_intensity == b.shadow_intensity \
					else a.shadow_intensity > b.shadow_intensity)
	return (shadowed + shafts).slice(0, HeavenloomFrame.SHADOW_LIMIT)


func _shadow_quad(index: int, shader: Shader, rect: Rect2) -> ShaderMaterial:
	if index == _quads.size():
		_quads.append(_quad(ShaderMaterial.new(), rect))
		_shadows.add_child(_quads[index])
	var quad := _quads[index]
	quad.visible = true
	quad.position = rect.position
	quad.scale = rect.size
	var mat: ShaderMaterial = quad.material
	mat.shader = shader
	mat.set_shader_parameter("mask", _mask.get_texture())
	mat.set_shader_parameter("scene_size", size)
	return mat


func _projection(item: Dictionary, light: Dictionary) -> Vector2:
	if light.directional:
		var reach := 1.0 / tan(deg_to_rad(maxf(0.5, light.elevation)))
		return Vector2(-cos(deg_to_rad(light.angle)) * reach, maxf(0.04, 0.28 * reach))
	var height := maxf(item.ground_y - light.at.y, 24.0)
	return Vector2(clampf((item.pivot_x - light.at.x) / height, -1.6, 1.6), clampf(30.0 / height, 0.12, 0.45))


func _shadow_area(item: Dictionary, projection: Vector2, blur: float) -> Rect2:
	var rect: Rect2 = item.rect
	var tall := maxf(0.0, item.ground_y - rect.position.y)
	var near := maxf(0.0, item.ground_y - rect.end.y)
	if tall <= near:
		return Rect2()
	var left := maxf(0.0, rect.position.x + minf(near * projection.x, tall * projection.x) - blur * 3.0)
	var top := maxf(0.0, item.ground_y + near * projection.y - blur * 2.0)
	var right := minf(size.x, rect.end.x + maxf(near * projection.x, tall * projection.x) + blur * 3.0)
	var bottom := minf(size.y, item.ground_y + tall * projection.y + blur * 2.0)
	return Rect2(left, top, maxf(0.0, right - left), maxf(0.0, bottom - top))


func _active_lights() -> Array:
	var active: Array = frame.lights.filter(func(light: Dictionary) -> bool:
		return (light.intensity > 0.0 or not light.opening.is_empty()) and not light.affects.is_empty())
	if active.size() > HeavenloomFrame.LIGHT_LIMIT:
		push_error("Heavenloom: supports at most %d lights at once." % HeavenloomFrame.LIGHT_LIMIT)
		active.resize(HeavenloomFrame.LIGHT_LIMIT)
	return active


func _light_arrays(names: Array[String]) -> Dictionary:
	var values := {}
	for field in names:
		var list := PackedVector4Array()
		list.resize(HeavenloomFrame.LIGHT_LIMIT)
		values[field] = list
	return values


func _update_lights(post: Dictionary, tiles: Dictionary) -> void:
	var selected := _active_lights()
	var values := _light_arrays(["lights", "colors", "shapes", "patterns", "directions", "shadow_options",
			"targets0", "targets1", "targets2", "targets3"])
	for i in selected.size():
		var light: Dictionary = selected[i]
		var effect: Dictionary = light.effect
		var angle := deg_to_rad(light.angle)
		values.lights[i] = Vector4(light.at.x, light.at.y, light.radius, light.intensity)
		values.colors[i] = Vector4(light.color.x, light.color.y, light.color.z, light.softness)
		values.shapes[i] = Vector4(HeavenloomFrame.SHAPES.find(effect.get("shape", "point")),
				deg_to_rad(effect.get("angle", 0.0)), cos(deg_to_rad(effect.get("spread", 60.0) / 2.0)),
				effect.get("aspect", 1.0))
		var circle: bool = effect.is_empty() or (effect.shape == "point" and effect.angle == 0.0
				and effect.get("aspect", 1.0) == 1.0)
		values.patterns[i] = Vector4(effect.get("patternScale", 6.0), effect.get("time", 0.0), float(circle), 0.0)
		values.directions[i] = Vector4(cos(angle), sin(angle), float(light.directional), light.shafts)
		values.shadow_options[i] = Vector4(tiles.get(light.id, -1), float(not light.front), float(light.modern),
				float(light.shadows))
		var words := PackedFloat32Array()
		words.resize(16)
		for index: int in light.affects:
			words[index >> 4] += float(1 << (index & 15))
		for group in 4:
			values["targets%d" % group][i] = Vector4(words[group * 4], words[group * 4 + 1],
					words[group * 4 + 2], words[group * 4 + 3])
	var exposure: float = post.get("exposure", 1.0)
	exposure = lerpf(exposure, post.get("nightExposure", exposure), frame.night)
	var mat: ShaderMaterial = _output.material
	for field: String in values:
		mat.set_shader_parameter(field, values[field])
	mat.set_shader_parameter("light_count", selected.size())
	mat.set_shader_parameter("ambient", frame.ambient)
	mat.set_shader_parameter("post", Vector4(post.get("vignette", 0.0), post.get("halo", 1.0), exposure, 0.0))
	mat.set_shader_parameter("rim_amount", post.get("rim", 0.5))


## Openings, painted light mask and color grade.
func _update_rooms(post: Dictionary) -> void:
	var selected := _active_lights()
	var values := _light_arrays(["apertures", "sky_flags", "bounce_plane0", "bounce_plane1",
			"bounce_color0", "bounce_color1"])
	for i in selected.size():
		var light: Dictionary = selected[i]
		var opening: Dictionary = light.opening
		if opening.is_empty():
			values.apertures[i] = Vector4(-1, 0, 0, 1)
			values.sky_flags[i] = Vector4(float(light.sky), float(light.obeys_darkness), 1, 0)
			continue
		var window: bool = opening.get("kind", "roof") == "window"
		var climbs: bool = window or opening.planes.any(func(plane: Dictionary) -> bool: return plane.has("wallY"))
		var dust: Dictionary = opening.get("dust", {})
		values.apertures[i] = Vector4(_openings.slot_of(light.id), opening.get("haze", 0.5) * (2.7 if window else 1.0),
				dust.get("count", 0.0), dust.get("speed", 1.0))
		values.sky_flags[i] = Vector4(float(light.sky) + (2.0 if climbs else 0.0), float(light.obeys_darkness),
				float(opening.get("skyTint", true)), opening.get("hazeDepth", 0.0))
		var bounces := _openings.bounce(light, _painted_color, _painted_reach)
		for plane in mini(2, bounces.size()):
			var color: Vector3 = bounces[plane].color
			values["bounce_plane%d" % plane][i] = bounces[plane].geometry
			values["bounce_color%d" % plane][i] = Vector4(color.x, color.y, color.z, maxf(color.x, maxf(color.y, color.z)))
	var mask: Dictionary = _scene.get("lightMask", {})
	var mat: ShaderMaterial = _output.material
	for field: String in values:
		mat.set_shader_parameter(field, values[field])
	if not mask.is_empty():
		mat.set_shader_parameter("paint_mask", _texture(mask.image))
	mat.set_shader_parameter("mask_options", Vector4(float(not mask.is_empty()), float(mask.get("reach", false)),
			post.get("darknessFloor", 0.25), 0.0))
	mat.set_shader_parameter("grade", Vector4(float(_is_graded()), post.get("contrast", 1.0), post.get("saturation", 1.0), 0.0))
	mat.set_shader_parameter("shadow_tint", HeavenloomFrame.tint(post, "shadowTint", current_hour()))
	mat.set_shader_parameter("highlight_tint", HeavenloomFrame.tint(post, "highlightTint", current_hour()))
	mat.set_shader_parameter("sprite_owners", _actors())
	mat.set_shader_parameter("sprite_shoulder", 0.0 if _openings.list.is_empty() else post.get("spriteShoulder", 0.75))
	mat.set_shader_parameter("opening_slots", float(maxi(1, _openings.list.size())))
	mat.set_shader_parameter("sky_tint", frame.sky.color)
	mat.set_shader_parameter("star_amount", frame.sky.stars)
	mat.set_shader_parameter("clock", maxf(0.0, time_ms) / 1000.0)


func _update_sky_cover() -> void:
	var selected := _active_lights()
	var values := _light_arrays(["cover_links", "cover_color0", "cover_color1"])
	for i in selected.size():
		var covers: Array = selected[i].covers
		for slot in covers.size():
			var share: Vector4 = covers[slot]
			values.cover_links[i][slot] = share.w
			values["cover_color%d" % slot][i] = share
		values.cover_links[i].z = float(selected[i].directional and selected[i].opening.is_empty())
	values.merge(HeavenloomSkyCover.uniforms(frame.covers, frame.draws, time_ms))
	var mat: ShaderMaterial = _output.material
	for field: String in values:
		mat.set_shader_parameter(field, values[field])


func _is_graded() -> bool:
	var post: Dictionary = _scene.get("post", {})
	for field in ["contrast", "saturation"]:
		if post.get(field, 1.0) != 1.0:
			return true
	for field in ["shadowTint", "shadowTintDusk", "shadowTintNight", "highlightTint"]:
		if post.get(field, "#ffffff").to_lower() != "#ffffff":
			return true
	return false


## Every layer except a painting that fills the whole scene and casts nothing.
func _actors() -> PackedVector4Array:
	var words := PackedVector4Array()
	words.resize(4)
	for item: Dictionary in frame.draws:
		if item.casts or not item.rect.encloses(Rect2(Vector2.ZERO, size)):
			var index: int = item.owner - 1
			words[index >> 6][(index >> 4) & 3] += float(1 << (index & 15))
	return words


func _image(image: String) -> Image:
	if not _pixels.has(image):
		_pixels[image] = _texture(image).get_image()
	return _pixels[image]


func _painted_color(at: Vector2) -> Vector3:
	var color := Vector3.ZERO
	for item: Dictionary in frame.draws:
		if not item.rect.has_point(at):
			continue
		var pixel: Vector2 = ((at.floor() + Vector2(0.5, 0.5) - item.rect.position) / item.scale).floor()
		if item.flip:
			pixel.x = item.region.size.x - 1.0 - pixel.x
		var paint := _image(item.image).get_pixelv(Vector2i(item.region.position + pixel))
		color = Vector3(paint.r, paint.g, paint.b) * paint.a + color * (1.0 - paint.a)
	return color


func _painted_reach(at: Vector2, obeys_darkness: bool) -> float:
	var mask: Dictionary = _scene.get("lightMask", {})
	if mask.is_empty():
		return 1.0
	var paint := _image(mask.image).get_pixelv(Vector2i(at))
	return (paint.g if mask.get("reach", false) else 1.0) * (1.0 - paint.r if obeys_darkness else 1.0)


func _vector4(rect: Rect2) -> Vector4:
	return Vector4(rect.position.x, rect.position.y, rect.size.x, rect.size.y)
