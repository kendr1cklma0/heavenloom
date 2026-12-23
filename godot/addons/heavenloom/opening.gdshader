shader_type canvas_item;
render_mode unshaded, blend_disabled;
// Projects one roof hole or window into the room. Runs only when the sun moves.
// Red: light on the floor and wall. Green: shaft in the air. Blue: the opening itself.

uniform sampler2D source : filter_nearest, repeat_disable;
uniform vec2 scene_size;
uniform float slot;
uniform vec4 bounds;
uniform float slope;
uniform float softness;
uniform vec4 planes; // y and depth of up to two floors
uniform int plane_count;
uniform vec4 projection; // window, side, direct strength, roof stretch or glass width
uniform vec4 wall0; // seam, vertical depth, wall mix, projected height
uniform vec4 wall1;

vec4 source_at(vec2 p) {
	ivec2 at = ivec2(floor(p) + vec2(0.0, slot * scene_size.y));
	ivec2 size = textureSize(source, 0);
	if (at.x < 0 || at.y < 0 || at.x >= size.x || at.y >= size.y) {
		return vec4(0.0);
	}
	return texelFetch(source, at, 0);
}

float shape(vec2 p) {
	if (p.x < 0.0 || p.y < 0.0 || p.x >= scene_size.x || p.y >= scene_size.y) {
		return 0.0;
	}
	return source_at(p).r;
}

float soft_shape(vec2 p) {
	float value = shape(p);
	if (softness >= 0.01) {
		value = (value * 2.0 + shape(p + vec2(softness, 0.0)) + shape(p - vec2(softness, 0.0))
				+ shape(p + vec2(0.0, softness)) + shape(p - vec2(0.0, softness))) / 6.0;
	}
	return value * (0.85 + 0.15 * source_at(p).g);
}

float hash(vec2 p) {
	return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

vec3 window_light(vec2 p) {
	float last_plane = max(planes.x, plane_count > 1 ? planes.z : planes.x);
	float edge = projection.y > 0.0 ? bounds.x + bounds.z : bounds.x;
	float travel = (p.x - edge) * projection.y;
	float shaft = 0.0;
	if (projection.z > 0.0 && travel >= 0.0 && p.y <= last_plane + 1.0) {
		for (int j = 0; j < 128; j++) {
			float sx = bounds.x + (float(j) + 0.5) * max(1.0, bounds.z / 128.0);
			if (sx >= bounds.x + bounds.z) {
				break;
			}
			shaft += soft_shape(vec2(sx, p.y - (p.x - sx) / slope));
		}
		shaft = min(0.3, shaft / projection.w * 0.6) * (projection.z / 0.6);
		shaft *= 1.0 - smoothstep(last_plane - 4.0, last_plane + 1.0, p.y);
	}
	float patch = 0.0;
	if (projection.z > 0.0 && travel >= 0.0) {
		for (int j = 0; j < plane_count; j++) {
			float line = j == 0 ? planes.x : planes.z;
			float depth = max(0.05, j == 0 ? planes.y : planes.w);
			float sx = edge - projection.y * (p.y - line) / depth;
			float sy = line - (p.x - sx) / slope;
			if (p.y >= line && p.y <= line + bounds.z * depth) {
				patch = max(patch, soft_shape(vec2(sx, sy)) * projection.z);
			}
		}
	}
	// A little sky stays around the frame, even on the side without sun.
	float dy = max(0.0, abs(p.y - (bounds.y + bounds.w * 0.5)) - bounds.w * 0.5);
	float glow = travel >= 0.0 ? 0.025 * exp(-travel / 7.0 - dy * dy / 32.0) : 0.0;
	return vec3(patch, shaft + glow, shape(p));
}

vec3 roof_light(vec2 p) {
	float shaft = 0.0;
	float shaft_end = max(planes.x + (wall0.z > 0.0 ? wall0.w : 0.0),
			plane_count > 1 ? planes.z + (wall1.z > 0.0 ? wall1.w : 0.0) : 0.0);
	if (p.y >= bounds.y && p.y <= shaft_end) {
		for (int j = 0; j < 128; j++) {
			float sy = bounds.y + (float(j) + 0.5) * max(1.0, bounds.w / 128.0);
			if (sy >= bounds.y + bounds.w || sy > p.y) {
				break;
			}
			shaft += soft_shape(vec2(p.x - slope * (p.y - sy), sy));
		}
		shaft = pow(clamp(shaft / max(1.0, min(128.0, bounds.w) * 0.5), 0.0, 1.0), 1.5);
	}
	float patch = 0.0;
	for (int j = 0; j < plane_count; j++) {
		float line = j == 0 ? planes.x : planes.z;
		float depth = max(0.05, j == 0 ? planes.y : planes.w);
		vec4 wall = j == 0 ? wall0 : wall1;
		if (wall.z > 0.0) {
			if (p.y >= line && p.y < line + wall.w) {
				float on_wall = 1.0 - smoothstep(wall.x - 2.0, wall.x + 2.0, p.y);
				float rows = min(p.y - line, max(0.0, wall.x - line)) / wall.y + max(0.0, p.y - wall.x) / depth;
				float sy = bounds.y + bounds.w - rows;
				float sx = p.x - slope * (min(p.y, wall.x) - sy);
				float blur = max(1.2, softness);
				float aperture = (soft_shape(vec2(sx, sy)) * 2.0
						+ soft_shape(vec2(sx - blur, sy)) + soft_shape(vec2(sx + blur, sy))
						+ soft_shape(vec2(sx, sy - blur)) + soft_shape(vec2(sx, sy + blur))) / 6.0;
				float feather = min(5.0, max(1.5, wall.w * 0.2));
				float fade = smoothstep(line, line + feather, p.y)
						* (1.0 - smoothstep(line + wall.w - feather, line + wall.w, p.y));
				patch = max(patch, min(aperture, shaft) * fade * (1.0 - 0.5 * wall.z * on_wall));
			}
			continue;
		}
		float sy = bounds.y + bounds.w - (p.y - line) / depth;
		if (p.y >= line && sy >= bounds.y && sy < bounds.y + bounds.w) {
			float center = bounds.x + bounds.z * 0.5;
			float sx = center + (p.x - center - slope * (line - sy)) / projection.w;
			patch = max(patch, soft_shape(vec2(sx, sy)) * (0.9 + 0.1 * hash(floor(vec2(sx, sy) / 4.0))));
		}
	}
	return vec3(patch, shaft, shape(p));
}

void fragment() {
	// Exact pixel centers: straight light puts the edges right between two pixels.
	vec2 p = floor(UV * scene_size) + 0.5;
	COLOR = vec4(projection.x > 0.5 ? window_light(p) : roof_light(p), 1.0);
}
