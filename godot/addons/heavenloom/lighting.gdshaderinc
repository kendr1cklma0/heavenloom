// One pass at display resolution. The art keeps its pixels, the light is smooth.

uniform sampler2D albedo : filter_nearest, repeat_disable;
uniform sampler2D mask : filter_nearest, repeat_disable;
uniform sampler2D shadow_map : filter_linear, repeat_disable; // four tiles, one per light
uniform vec2 scene_size;
uniform vec3 ambient;
uniform vec4 post; // vignette, halo, exposure
uniform float rim_amount;
uniform int light_count;
uniform vec4 lights[16]; // x, y, radius, intensity
uniform vec4 colors[16]; // rgb, softness
uniform vec4 shapes[16]; // kind, angle, cone edge, aspect
uniform vec4 patterns[16]; // size, time, plain circle
uniform vec4 directions[16]; // toward the source, is directional, shafts
uniform vec4 shadow_options[16]; // tile, behind the scene, rim and body shading, has shadows
uniform vec4 targets0[16]; // which layers a light reaches, one bit each
uniform vec4 targets1[16];
uniform vec4 targets2[16];
uniform vec4 targets3[16];

#ifdef ROOMS
// Openings, the painted light mask and the color grade.
uniform sampler2D paint_mask : filter_nearest, repeat_disable; // red: darkness, green: sun reach
uniform sampler2D opening_map : filter_linear, repeat_disable;
uniform float opening_slots;
uniform vec4 mask_options; // has a mask, has a reach channel, ambient kept in darkness
uniform vec4 grade; // on, contrast, saturation
uniform vec3 shadow_tint;
uniform vec3 highlight_tint;
uniform vec4 apertures[16]; // slot, haze, dust count, dust speed
uniform vec4 sky_flags[16]; // reach, obeys darkness, shows the sky, far haze
uniform vec4 bounce_plane0[16];
uniform vec4 bounce_plane1[16];
uniform vec4 bounce_color0[16];
uniform vec4 bounce_color1[16];
uniform vec4 sprite_owners[4]; // layers that are not the backdrop
uniform float sprite_shoulder;
uniform vec3 sky_tint;
uniform float star_amount;
uniform float clock;

float art_hash(vec2 p) {
	return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

vec3 sky_color(vec2 p) {
	float star = star_amount > 0.0 ? step(0.995, art_hash(floor(p))) * star_amount : 0.0;
	return sky_tint + star * vec3(0.6, 0.7, 0.9);
}

float dust_mote(vec2 p, float count, float speed) {
	vec2 q = p + vec2(clock * speed * 0.7, clock * speed * 1.4);
	vec2 cell = floor(q / 16.0);
	float density = min(1.0, count * 256.0 / (scene_size.x * scene_size.y));
	vec2 mote = cell * 16.0 + floor(vec2(art_hash(cell), art_hash(cell + 19.0)) * 16.0);
	vec2 d = abs(floor(q) - mote);
	return step(1.0 - density, art_hash(cell + 71.0)) * (1.0 - step(0.5, max(d.x, d.y)));
}

vec3 bounce_at(vec2 p, vec4 plane, vec4 color) {
	if (color.a <= 0.0) {
		return vec3(0.0);
	}
	vec2 d = p - plane.xy;
	d.x = max(0.0, abs(d.x) - plane.z) / 85.0;
	d.y = max(0.0, abs(d.y) - plane.w) / (d.y < 0.0 ? 95.0 : 32.0);
	return color.rgb * exp(-1.5 * dot(d, d));
}

vec3 graded(vec3 color) {
	const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
	color *= mix(shadow_tint, highlight_tint, smoothstep(0.08, 0.75, dot(color, LUMA)));
	color = mix(vec3(dot(color, LUMA)), color, grade.z);
	return max(vec3(0.0), (color - 0.18) * grade.y + 0.18);
}
#endif

#ifdef SKY
#include "sky_cover.gdshaderinc"
#endif

vec4 mask_at(vec2 p) {
	if (p.x < 0.0 || p.y < 0.0 || p.x >= scene_size.x || p.y >= scene_size.y) {
		return vec4(0.0);
	}
	return texture(mask, p / scene_size);
}

float visibility_at(float tile, vec2 p) {
	vec2 origin = vec2(mod(tile, 2.0), floor(tile / 2.0)) * scene_size;
	return texture(shadow_map, (origin + clamp(p, vec2(0.5), scene_size - 0.5)) / (scene_size * 2.0)).r;
}

float reaches(int i, float index) {
	if (index < 0.0) {
		return 0.0;
	}
	int group = int(floor(index / 16.0));
	vec4 words = group < 4 ? targets0[i] : group < 8 ? targets1[i] : group < 12 ? targets2[i] : targets3[i];
	return mod(floor(words[group % 4] / exp2(mod(index, 16.0))), 2.0);
}

#ifdef ROOMS
bool is_actor(float index) {
	if (sprite_shoulder <= 0.0 || index < 0.0) {
		return false;
	}
	int group = int(floor(index / 16.0));
	return mod(floor(sprite_owners[group / 4][group % 4] / exp2(mod(index, 16.0))), 2.0) > 0.5;
}
#endif

float falloff_at(int i, vec2 delta, float dist) {
	float radius = max(lights[i].z, 0.001);
	float power = mix(0.8, 2.2, colors[i].a);
	if (patterns[i].z > 0.5) {
		return pow(max(0.0, 1.0 - dist / radius), power);
	}
	vec2 direction = vec2(cos(shapes[i].y), sin(shapes[i].y));
	float along = dot(delta, direction);
	float across = dot(delta, vec2(-direction.y, direction.x));
	float aspect = max(0.05, shapes[i].w);
	float falloff = pow(max(0.0, 1.0 - length(vec2(along, across / aspect)) / radius), power);
	float kind = shapes[i].x;
	float size = max(1.0, patterns[i].x);
	float time = patterns[i].y;
	if (kind > 0.5 && kind < 2.5) {
		float alignment = dist < 0.001 ? 1.0 : along / dist;
		float edge = shapes[i].z;
		falloff *= smoothstep(edge, min(1.0, edge + 0.12), alignment);
		if (kind > 1.5) {
			float leaves = sin(across / size * 2.9 + sin(along / size + time) * 1.7)
					* sin(along / size * 1.9 - time * 0.35);
			falloff *= 0.12 + 0.88 * smoothstep(-0.2, 0.55, leaves);
		}
	} else if (kind > 2.5 && kind < 3.5) {
		float depth = clamp(along / radius, 0.0, 1.0);
		float width = radius * aspect * (0.15 + 0.85 * depth);
		float envelope = max(0.0, 1.0 - abs(across) / max(1.0, width)) * (1.0 - depth);
		float ripple = sin(along / size * 6.283 + time * 2.0 + sin(across / size + time) * 0.7);
		falloff = step(0.0, along) * envelope * smoothstep(0.05, 0.85, ripple);
	} else if (kind > 3.5) {
		float wave = sin(along / size * 2.3 + time) + sin(across / size * 2.7 - time * 0.8);
		falloff *= 0.15 + 0.85 * pow(max(0.0, 1.0 - abs(wave)), 4.0);
	}
	return falloff;
}

vec4 shade(vec2 p) {
	vec2 center = floor(p) + 0.5;
	vec4 base = texture(albedo, center / scene_size);
	vec4 m = mask_at(center);
	// Layers with "lit": false keep their painted color.
	if (m.a > 0.5 && m.b == 0.0) {
		return base;
	}
	float index = floor(m.b * 255.0 + 0.5) - 1.0;
	bool sprite = m.r > 0.5;
	vec3 illumination = ambient;
	vec3 halo = vec3(0.0);
#ifdef ROOMS
	vec4 painted = texture(paint_mask, center / scene_size);
	float darkness = mask_options.x > 0.5 ? painted.r : 0.0;
	float reach = mask_options.y > 0.5 ? painted.g : 1.0;
	float kept = 1.0 - darkness * (1.0 - mask_options.z);
	illumination *= kept;
	bool actor = is_actor(index);
	float sky_coverage = 0.0;
	float beam_energy = 0.0;
#endif
#ifdef SKY
	vec3 leaf_light = vec3(0.0);
#endif
	for (int i = 0; i < light_count; i++) {
		float receives = reaches(i, index);
#ifdef ROOMS
		bool aperture = apertures[i].x >= 0.0;
		vec4 opening = vec4(0.0);
		if (aperture) {
			vec2 at = clamp(colors[i].a < 0.01 ? center : p, vec2(0.5), scene_size - 0.5);
			at.y += apertures[i].x * scene_size.y;
			opening = texture(opening_map, at / vec2(scene_size.x, scene_size.y * opening_slots));
			sky_coverage = max(sky_coverage, opening.b * receives * sky_flags[i].z);
		}
#endif
		if (lights[i].w <= 0.0) {
			continue;
		}
		vec3 radiance = colors[i].rgb * lights[i].w;
#ifdef SKY
		vec3 spots;
		vec4 cover = sky_cover_at(center, index + 1.0, sprite, i, scene_size, spots);
#endif
		vec2 delta = p - lights[i].xy;
		bool directional = directions[i].z > 0.5;
		float dist = length(delta);
		float falloff = directional ? 1.0 : falloff_at(i, delta, dist);
		float tile = shadow_options[i].x;
		bool behind = shadow_options[i].y > 0.5;
		bool modern = shadow_options[i].z > 0.5;
		float shaft_visibility = tile < 0.0 ? 1.0 : visibility_at(tile, sprite ? center : p);
		float visibility = shadow_options[i].w > 0.5 ? shaft_visibility : 1.0;
		vec2 away = lights[i].xy - center;
		vec2 toward = directional ? directions[i].xy : away / max(length(away), 0.001);
		float body = sprite && modern && behind ? 0.35 : 1.0;
#ifdef ROOMS
		float stands = max(m.r, float(actor));
		if (aperture) {
			falloff = max(opening.r, opening.g * stands * 0.55);
			body = sprite ? 1.0 : body;
		}
		// Actors and light climbing a wall do not need a painted floor.
		bool free = aperture && (stands > 0.5 || (sky_flags[i].x > 1.5 && opening.r > 0.0));
		falloff *= sky_flags[i].x > 0.5 && !free ? reach : 1.0;
		falloff *= sky_flags[i].y > 0.5 ? 1.0 - darkness : 1.0;
		illumination += (bounce_at(p, bounce_plane0[i], bounce_color0[i])
				+ bounce_at(p, bounce_plane1[i], bounce_color1[i])) * receives * kept;
		if (actor && aperture) {
#ifdef SKY
			beam_energy += lights[i].w * dot(cover.rgb, vec3(1.0 / 3.0)) * falloff * receives;
#else
			beam_energy += lights[i].w * falloff * receives;
#endif
		}
#endif
		float rim = 0.0;
		if (sprite && modern && receives > 0.0 && rim_amount > 0.0) {
			vec4 neighbor = mask_at(floor(center + toward * 1.6) + 0.5);
			rim = abs(neighbor.b - m.b) > 0.001 ? rim_amount * (behind ? 1.5 : 0.25) : 0.0;
		}
		float open = max(receives, 1.0 - m.a);
#ifdef SKY
		leaf_light += radiance * spots * falloff * receives * (visibility * body + rim);
		halo += radiance * cover.w * cover_links[i].z * 0.12 * shaft_visibility * open;
		radiance *= cover.rgb;
#endif
		illumination += radiance * falloff * receives * (visibility * body + rim);
#ifdef ROOMS
		if (aperture) {
			float mote = dust_mote(center, apertures[i].z, apertures[i].w) * opening.g;
			float lift = 1.0 + sky_flags[i].w * (1.0 - smoothstep(0.35, 0.8, p.y / scene_size.y));
			halo += radiance * (opening.g * apertures[i].y * 0.13 * lift + mote * 0.65) * open;
			continue;
		}
#endif
		if (directional) {
			halo += radiance * directions[i].w * post.y * 0.12 * shaft_visibility * open;
		} else {
			float spread = max(max(lights[i].z, 0.001) * 0.11, 4.0);
			halo += radiance * 0.2 * post.y * exp(-dist * dist / (2.0 * spread * spread)) * open;
		}
	}
	vec3 glow = base.rgb * m.g;
	vec3 color = base.rgb * illumination;
#ifdef ROOMS
	bool in_beam = actor && beam_energy > 0.0;
	if (in_beam) {
		// Keep the drawing of a character readable in full sun.
		float peak = max(illumination.r, max(illumination.g, illumination.b));
		float excess = max(0.0, peak - 1.35);
		color *= (min(peak, 1.35) + excess / (1.0 + 3.0 * sprite_shoulder * excess)) / max(peak, 0.00001);
		halo *= mix(vec3(1.0), base.rgb / max(base.a, 0.00001), sprite_shoulder)
				/ (1.0 + 12.0 * sprite_shoulder * beam_energy);
	}
	color = mix(color, sky_color(center) * base.a, sky_coverage);
#endif
	color = max(color, glow) + glow * 0.5;
	color = (color + halo) * post.z;
	float vignette = 1.0 - post.x * smoothstep(0.35, 0.85, length((p / scene_size - 0.5) * vec2(1.0, 0.8)));
	color *= vignette;
	float halo_alpha = clamp(max(halo.r, max(halo.g, halo.b)) * post.z, 0.0, 1.0);
	float alpha = base.a + halo_alpha * (1.0 - base.a);
	vec3 straight = color / max(alpha, 0.00001);
	vec3 over = max(straight - 0.8, vec3(0.0));
	color = (min(straight, vec3(0.8)) + over / (1.0 + 5.0 * over)) * alpha;
#ifdef ROOMS
	if (in_beam) {
		float peak = max(straight.r, max(straight.g, straight.b));
		float excess = max(0.0, peak - 0.72);
		color = straight * ((min(peak, 0.72) + 0.21 * excess / (0.21 + excess)) / max(peak, 0.00001)) * alpha;
	}
#endif
#ifdef SKY
	color = with_spots(color, base.rgb, leaf_light * post.z * vignette, alpha);
#endif
	color = max(color, glow);
#ifdef ROOMS
	if (grade.x > 0.5) {
		color = graded(color / max(alpha, 0.00001)) * alpha;
	}
#endif
	return vec4(min(color, vec3(alpha)), alpha);
}

void fragment() {
	COLOR = shade(UV * scene_size);
}
