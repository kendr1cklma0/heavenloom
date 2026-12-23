@tool
class_name HeavenloomRelief
extends RefCounted
## Where the sun or moon stands for a painting with a relief image, and the
## colors it brings. Same maths as resolveRelief() in the JavaScript package.


## Values for relief.gdshader.
static func uniforms(relief: Dictionary, hour: float, size: Vector2) -> Dictionary:
	var light := _light(relief, hour)
	var across: float = light.across
	var low: float = light.low
	var strength: float = light.strength
	var day: bool = light.daylight
	# Dawn is pale gold over blue shade; dusk is deep orange over violet.
	var dawn := fposmod(hour, 24.0) < 12.0
	var key := Vector3(1.0, 1.05, 1.14)
	var shade := Vector3(0.72, 0.78, 0.92)
	var glow := Vector3(0.62, 0.76, 1.0)
	var air := Vector3(0.16, 0.22, 0.38)
	if day:
		key = Vector3(1.08, 1.06, 1.01).lerp(Vector3(1.14, 1.07, 0.94) if dawn else Vector3(1.18, 1.04, 0.88), low)
		shade = Vector3(0.76, 0.8, 0.91).lerp(Vector3(0.74, 0.79, 0.91) if dawn else Vector3(0.78, 0.73, 0.87), low)
		glow = Vector3(1.0, 0.96, 0.82).lerp(Vector3(1.0, 0.88, 0.62) if dawn else Vector3(1.0, 0.66, 0.34), low)
		air = Vector3(0.8, 0.88, 0.94).lerp(Vector3(0.96, 0.86, 0.76) if dawn else Vector3(0.98, 0.66, 0.5), low)
	var source := size * Vector2(0.5 + 0.62 * across, lerpf(0.3, -0.35, light.altitude))
	if relief.has("gap"):
		source = Vector2(relief.gap.x + across * 26.0, relief.gap.y)
	var values := {
		"to_sun": Vector3(across * cos(light.elevation), sin(light.elevation), 0.45),
		"thrown": Vector4(relief.get("shadow", 0.55) * strength, lerpf(0.55, 1.0, low), lerpf(0.09, 0.2, low),
				relief.get("depth", 26.0)),
		"look": Vector4(relief.get("surface", 0.0) * lerpf(1.0, 1.7, low), strength,
				relief.get("haze", 0.08) * (0.5 + 0.5 * low), light.slope),
		"beam": Vector4(source.x, source.y,
				relief.get("rays", 0.35) * (lerpf(0.22, 1.0, low) if day else 0.4) * strength, relief.get("seed", 0.0)),
		"spread": lerpf(0.2, 0.5, low),
		"indoor": float(relief.has("gap")),
		"key": key,
		"shade": shade,
		"glow": glow,
		"air": air,
	}
	# Rounded, so the painting is not drawn again for changes nobody can see.
	for field: String in values:
		values[field] = (values[field] * 10000.0).round() / 10000.0 if not values[field] is float \
				else roundf(values[field] * 10000.0) / 10000.0
	return values


## Sun and moon both rise on one side of the painting and set on the other.
static func _light(relief: Dictionary, hour: float) -> Dictionary:
	var h := fposmod(hour, 24.0)
	var cycle := HeavenloomFrame.sky_cycle(h)
	var daylight := h >= 5.25 and h < 18.75
	var night := h + 24.0 if h < 12.0 else h
	var phase := clampf((h - 5.5) / 13.0 if daylight else (night - 18.5) / 11.0, 0.0, 1.0)
	var across := (1.0 if relief.get("rise", "left") == "right" else -1.0) * cos(phase * PI)
	var altitude := sin(phase * PI)
	# Fades through the handoff, so the direction never jumps while visible.
	var settled := clampf((5.25 - h if h < 12.0 else h - 18.75) / 0.75, 0.0, 1.0)
	var elevation := deg_to_rad(16.0 + 56.0 * altitude)
	return {
		"across": across,
		"altitude": altitude,
		"daylight": daylight,
		"elevation": elevation,
		"low": 1.0 - clampf((altitude - 0.18) / 0.62, 0.0, 1.0) if daylight else 0.25,
		# Ground pixels a shadow travels sideways per pixel of height, toward the source.
		"slope": clampf(1.0 / tan(elevation), 0.25, 2.1) * across,
		"strength": clampf(cycle.sun / 0.85, 0.0, 1.0) if daylight
				else clampf(cycle.moon / 0.65, 0.0, 1.0) * 0.55 * settled,
	}
