// Cloud shadows and sunlight through leaves, for up to two suns or moons. The
// hash uses whole numbers only, so every graphics card draws the same pattern.

uniform sampler2D canopy_area : filter_nearest, repeat_disable; // per source: the painted area, then one row of its columns
uniform vec4 cover_owners[16]; // layers that receive clouds and leaf light, one bit each
uniform vec4 cover_links[16]; // share of the first and second source in each light, is directional
uniform vec4 cover_color0[16];
uniform vec4 cover_color1[16];
uniform vec4 cloud_shape[2]; // scale, coverage, bands, strength
uniform vec4 cloud_motion[2]; // drift, change, height, seed
uniform vec4 canopy_shape[2]; // scale, openness, bands, strength
uniform vec4 canopy_motion[2]; // sway x and y, height, seed
uniform vec4 cover_geometry[2]; // slope, has a painted area, shafts of clouds, shafts of leaves
uniform vec4 canopy_style[2]; // floor, time, shimmer, extra light in a spot

float cover_hash(vec3 p) {
	p = mod(p, 251.0);
	float n = mod(p.x * 17.0 + p.y * 59.0 + p.z * 113.0, 251.0);
	return mod(n * n * 13.0 + n * 7.0, 251.0) / 250.0;
}

float cover_noise(vec3 p) {
	vec3 cell = floor(p);
	vec3 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	float a = mix(cover_hash(cell), cover_hash(cell + vec3(1.0, 0.0, 0.0)), f.x);
	float b = mix(cover_hash(cell + vec3(0.0, 1.0, 0.0)), cover_hash(cell + vec3(1.0, 1.0, 0.0)), f.x);
	float c = mix(cover_hash(cell + vec3(0.0, 0.0, 1.0)), cover_hash(cell + vec3(1.0, 0.0, 1.0)), f.x);
	float d = mix(cover_hash(cell + vec3(0.0, 1.0, 1.0)), cover_hash(cell + vec3(1.0, 1.0, 1.0)), f.x);
	return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}

float cover_gap(float n, float open, float bands) {
	if (open <= 0.0) {
		return 0.0;
	}
	if (open >= 1.0) {
		return 1.0;
	}
	if (bands < 0.5) {
		return step(1.0 - open, n);
	}
	return floor(clamp((n - (1.0 - open)) / 0.18 + 0.5, 0.0, 1.0) * bands + 0.5) / bands;
}

// Six soft gaps per cluster add up to one irregular patch with loose specks
// around it. A cluster never reaches further than 0.7 of the spacing, so four
// cells are enough however dense the leaves are.
float leaf_spots(vec2 p, vec4 shape, float seed, vec4 style) {
	float size = clamp(shape.x, 1.0, 16.0);
	float spacing = size * 4.0;
	vec2 cell = floor(p / spacing - 0.5);
	float sum = 0.0;
	for (int i = 0; i < 4; i++) {
		vec2 c = cell + vec2(float(i % 2), float(i / 2));
		float group = cover_hash(vec3(floor(c * 0.4), seed + 43.0));
		if (cover_hash(vec3(c, seed + 13.0)) > shape.y * (0.45 + 0.8 * group)) {
			continue;
		}
		vec2 anchor = (c + 0.3 + 0.4 * vec2(cover_hash(vec3(c, seed)), cover_hash(vec3(c, seed + 7.0)))) * spacing;
		vec2 local = abs(p - anchor);
		if (max(local.x, local.y) > spacing * 0.7) {
			continue;
		}
		for (int j = 0; j < 6; j++) {
			float z = seed + float(j) * 29.0;
			float h = cover_hash(vec3(c, z + 19.0));
			float radius = size * (j == 0 ? 0.85 + 0.5 * h : 0.25 + 0.8 * h * h);
			vec2 offset = vec2(cover_hash(vec3(c, z + 23.0)), cover_hash(vec3(c, z + 31.0))) - 0.5;
			vec2 d = (p - anchor - offset * size * (j == 0 ? 1.0 : 3.4)) / radius;
			float k = max(0.0, 1.0 - dot(d, d));
			if (k > 0.0 && cover_hash(vec3(c, z + 47.0)) < style.z) {
				float phase = cover_hash(vec3(c, z + 53.0)) * 6.2831853;
				float rate = 0.75 + 0.5 * cover_hash(vec3(c, z + 59.0));
				k *= smoothstep(-0.9, 0.6, sin(style.y * rate + phase));
			}
			sum += k;
		}
	}
	float v = clamp(sum * 1.25, 0.0, 1.0);
	return shape.z < 0.5 ? step(0.5, v) : floor(v * shape.z + 0.5) / shape.z;
}

bool cover_reaches(int slot, int kind, float owner) {
	int group = int(floor(owner / 16.0));
	vec4 words = cover_owners[slot * 8 + kind * 4 + group / 4];
	return mod(floor(words[group % 4] / exp2(mod(owner, 16.0))), 2.0) > 0.5;
}

// How much sun is left, light in the air, and extra light in a leaf spot.
vec3 cover_at(vec2 p, int slot, float owner, bool caster, vec2 scene) {
	vec4 clouds = cloud_shape[slot];
	vec4 drift = cloud_motion[slot];
	vec4 canopy = canopy_shape[slot];
	vec4 sway = canopy_motion[slot];
	vec4 geometry = cover_geometry[slot];
	vec4 style = canopy_style[slot];
	float cloud = 1.0;
	float leaf = 1.0;
	float air = 0.0;
	float spot = 0.0;
	if (clouds.y > 0.0 && (clouds.w > 0.0 || geometry.z > 0.0) && cover_reaches(slot, 0, owner)) {
		vec3 q = vec3((p.x - geometry.x * (p.y + drift.z) - drift.x) / clouds.x, p.y / (clouds.x * 3.0), drift.y + drift.w);
		float n = cover_noise(q) * 0.75 + cover_noise(q * 2.03 + 17.0) * 0.25;
		float gap = cover_gap(n, 1.0 - clouds.y, clouds.z);
		cloud = 1.0 - clouds.w * (1.0 - gap);
		air += geometry.z * gap;
	}
	bool inside = true;
	if (geometry.y > 0.5) {
		// A character is lit wherever its column crosses the painted area.
		int row = slot * (int(scene.y) + 1) + (caster ? int(scene.y) : int(p.y));
		inside = texelFetch(canopy_area, ivec2(int(p.x), row), 0).r > 0.5;
	}
	if (inside && canopy.y < 1.0 && (canopy.w > 0.0 || geometry.w > 0.0) && cover_reaches(slot, 1, owner)) {
		float slope = clamp(geometry.x, -0.65, 0.65) * 0.5;
		// A side view foreshortens the floor; upright surfaces stretch the light.
		float flatten = style.x >= 0.0 && p.y >= style.x && !caster ? 2.5 : 0.75;
		vec2 q = vec2(p.x - slope * (p.y + sway.z) - sway.x, (p.y - style.x) * flatten + style.x - sway.y);
		float gap = canopy.y <= 0.0 ? 0.0 : leaf_spots(q, canopy, sway.w, style);
		leaf = 1.0 - 0.1 * canopy.w * (1.0 - gap);
		spot = style.w * canopy.w * gap * cloud;
		// The air is a separate, much fainter field.
		vec3 a = vec3((p.x - geometry.x * (p.y + sway.z) - sway.x) / max(6.0, canopy.x * 3.0),
				p.y / max(30.0, canopy.x * 15.0), sway.w);
		air += geometry.w * cover_gap(cover_noise(a), canopy.y, 4.0) * cloud * 0.2;
	}
	return vec3(cloud * leaf, air, spot);
}

// Transmission by color, light in the air in alpha, and the extra leaf light.
vec4 sky_cover_at(vec2 p, float owner, bool caster, int light, vec2 scene, out vec3 spots) {
	vec4 result = vec4(1.0, 1.0, 1.0, 0.0);
	spots = vec3(0.0);
	if (cover_links[light].x > 0.0) {
		vec3 v = cover_at(p, 0, owner, caster, scene);
		result += vec4((v.x - 1.0) * cover_color0[light].rgb, v.y * cover_links[light].x);
		spots += v.z * cover_color0[light].rgb;
	}
	if (cover_links[light].y > 0.0) {
		vec3 v = cover_at(p, 1, owner, caster, scene);
		result += vec4((v.x - 1.0) * cover_color1[light].rgb, v.y * cover_links[light].y);
		spots += v.z * cover_color1[light].rgb;
	}
	return result;
}

// Adds leaf light without bleaching the paint: one scale for all three channels
// keeps the hue, and strong sun turns skin pale instead of orange.
vec3 with_spots(vec3 color, vec3 paint, vec3 spots, float alpha) {
	vec3 sunlit = mix(paint, vec3(max(paint.r, max(paint.g, paint.b))), 0.3) * spots;
	vec3 fits = max(vec3(0.0), vec3(alpha * 0.94) - color) / max(sunlit, vec3(0.00001));
	float ratio = 1.0 / max(0.00001, min(fits.r, min(fits.g, fits.b)));
	float shoulder = max(0.0, ratio - 0.6);
	float response = min(ratio, 0.6) + shoulder / (1.0 + shoulder / 0.4);
	return color + sunlit * (response / ratio);
}
