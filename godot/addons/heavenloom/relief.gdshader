shader_type canvas_item;
render_mode unshaded, blend_disabled;
// Relights the painting from its relief image: shadows that turn with the hour,
// a warm and a cool side, haze and shafts of light in the air. Runs again only
// when the hour or a layer changes.
//
// Relief image: red and green are the surface normal, 0.5 faces the viewer. Blue
// is the height above the ground in scene pixels, up to 252. 253 is a backdrop
// without cast shadows, 254 far scenery and 255 open sky.

uniform sampler2D albedo : filter_nearest, repeat_disable;
uniform sampler2D relief : filter_nearest, repeat_disable;
uniform vec2 scene_size;
uniform vec3 to_sun;
uniform vec4 thrown; // shadow strength, ground stretch, lean on the ground, thickness of objects
uniform vec4 look; // surface, strength, haze, slope
uniform vec4 beam; // source x and y, strength of the shafts, seed
uniform float spread;
uniform float indoor;
uniform vec3 key;
uniform vec3 shade;
uniform vec3 glow;
uniform vec3 air;

float height_at(vec2 p) {
	return floor(texelFetch(relief, ivec2(p), 0).b * 255.0 + 0.5);
}

float hash(float n) {
	return fract(sin(n * 127.1) * 43758.547);
}

float ripple(float x) {
	float i = floor(x);
	float f = fract(x);
	f = f * f * (3.0 - 2.0 * f);
	return mix(hash(i), hash(i + 1.0), f);
}

// Walks from the surface toward the light. "lean" is how far the ray's contact
// line moves up the ground for each pixel it climbs.
float blocked(vec2 p, float height, float slope, float lean) {
	float hit = 0.0;
	// A painted wall must not shade itself where its contact line is slanted.
	float near = height < 1.5 ? -1.5 : 3.0;
	for (int i = 0; i < 72; i++) {
		float t = 1.5 + float(i) * (1.0 + float(i) * 0.012);
		vec2 q = floor(p + vec2(slope * t, -t * (1.0 + lean))) + 0.5;
		if (q.x < 0.0 || q.y < 0.0 || q.x > scene_size.x) {
			break;
		}
		float h = height_at(q);
		float behind = h - (height + t);
		// A few pixels of solid make a full shadow; a tip or a rope only dims.
		if (h < 252.5 && h > 1.5 && behind > near && behind < thrown.w) {
			hit += 0.1;
		}
		if (hit > 0.99) {
			break;
		}
	}
	return min(hit, 1.0);
}

vec4 relit(vec2 p) {
	vec4 base = texelFetch(albedo, ivec2(p), 0);
	if (base.a <= 0.0) {
		return base;
	}
	vec4 texel = texelFetch(relief, ivec2(p), 0);
	float height = floor(texel.b * 255.0 + 0.5);
	bool sky = height > 254.5;
	bool far = height > 252.5 && !sky;
	vec3 color = base.rgb;

	// Broad fall-off across the frame: the sun's side is warm, the other cool.
	vec2 toward = beam.xy - p;
	float reach = length(toward);
	vec2 direction = toward / max(reach, 0.001);
	float side = clamp(0.5 + 0.5 * dot((p - scene_size * 0.5) / (scene_size * 0.5), direction * vec2(1.0, 0.6)), 0.0, 1.0);

	if (!sky) {
		vec3 n = vec3((texel.rg - 0.5) * 2.0, 0.0);
		n.z = sqrt(max(0.05, 1.0 - dot(n.xy, n.xy)));
		float facing = (dot(n, to_sun) - to_sun.z) * look.x;
		float shadow = 0.0;
		if (!far && thrown.x > 0.0) {
			float lean = height < 1.5 ? thrown.z : -thrown.y;
			// A wide sun: the farther the shadow falls, the softer its edge.
			for (int i = -2; i < 3; i++) {
				float k = float(i);
				shadow += blocked(p, height, look.w * (1.0 + k * 0.11) + k * 0.05, lean) * (3.0 - abs(k)) / 9.0;
			}
		}
		float lit = 1.0 - shadow * thrown.x;
		float warm = clamp(facing, 0.0, 1.0) * lit;
		float cool = clamp(-facing, 0.0, 1.0);
		vec3 light = mix(shade, key, clamp(lit * mix(1.0, side, spread), 0.0, 1.0));
		light *= 1.0 + warm * 0.9 - cool * 0.55;
		light += key * warm * 0.12;
		if (far) {
			light = mix(vec3(1.0), light, 0.55);
		}
		color *= mix(vec3(1.0), light, look.y);
		if (height > 253.5) {
			color = mix(color, air, look.z);
		}
	}

	// Light in the air: gaps between the painted silhouettes let it through.
	if (beam.z > 0.0) {
		float open = 0.0;
		float weight = 0.0;
		float span = min(reach, 190.0);
		for (int i = 0; i < 40; i++) {
			vec2 q = clamp(p + direction * span * (float(i) + 0.5) / 40.0, vec2(0.5), scene_size - 0.5);
			float h = height_at(q);
			float w = 1.0 - float(i) / 52.0;
			open += w * (h > 254.5 ? 1.0 : (h > 253.5 ? 0.6 : 0.0));
			weight += w;
		}
		open /= weight;
		float angle = atan(toward.y, toward.x);
		float streak = 0.12 + 0.88 * smoothstep(0.25, 0.8,
				ripple(angle * 26.0 + beam.w) * 0.65 + ripple(angle * 61.0 - beam.w) * 0.35);
		float amount = smoothstep(0.06, 0.75, open) * streak * beam.z * (0.45 + 0.55 * side);
		amount *= sky ? 0.5 : (far ? 0.85 : 0.7);
		// Dark paint on near objects is a doorway or a room: it stays dark.
		if (!sky && !far) {
			amount *= mix(smoothstep(0.1, 0.3, dot(base.rgb, vec3(0.299, 0.587, 0.114))), 1.0, indoor);
		}
		amount = floor(amount * 28.0 + 0.5) / 28.0;
		color += glow * amount * (1.0 - color);
	}
	return vec4(clamp(color, 0.0, 1.0) * base.a, base.a);
}

void fragment() {
	COLOR = relit(floor(UV * scene_size) + 0.5);
}
