shader_type canvas_item;
render_mode unshaded, blend_mul;
// Lays the silhouette of one sprite on the ground, away from one light.

uniform sampler2D source : filter_nearest, repeat_disable;
uniform sampler2D mask : filter_nearest, repeat_disable;
uniform vec2 scene_size;
uniform vec4 area; // the part of the scene this quad covers
uniform vec4 sprite; // position and size in the scene
uniform vec4 crop; // the frame inside the source image
uniform float flipped;
uniform float layer_owner;
uniform float ground_y;
uniform vec2 projection;
uniform float strength;
uniform float softness;

float silhouette(vec2 q) {
	vec2 pixel = (q - sprite.xy) * crop.zw / sprite.zw;
	if (pixel.x < 0.0 || pixel.y < 0.0 || pixel.x >= crop.z || pixel.y >= crop.w) {
		return 0.0;
	}
	pixel = floor(pixel);
	if (flipped > 0.5) {
		pixel.x = crop.z - 1.0 - pixel.x;
	}
	return texelFetch(source, ivec2(crop.xy + pixel), 0).a > 0.0 ? 1.0 : 0.0;
}

float visibility(vec2 p) {
	float receiver = floor(texture(mask, (floor(p) + 0.5) / scene_size).b * 255.0 + 0.5);
	if (p.y < ground_y || abs(receiver - layer_owner) < 0.5) {
		return 1.0;
	}
	float h = (p.y - ground_y) / projection.y;
	vec2 q = vec2(p.x - h * projection.x, ground_y - h);
	float reach = h / max(1.0, ground_y - sprite.y);
	float blur = softness * (0.25 + reach);
	float occlusion = (silhouette(q) * 2.0
			+ silhouette(q + vec2(blur, 0.0)) + silhouette(q - vec2(blur, 0.0))
			+ silhouette(q + vec2(0.0, blur)) + silhouette(q - vec2(0.0, blur))) / 6.0;
	return 1.0 - strength * occlusion * (1.0 - clamp(reach, 0.0, 1.0) * 0.6) * 0.96;
}

void fragment() {
	COLOR = vec4(vec3(visibility(floor(area.xy + UV * area.zw) + 0.5)), 1.0);
}
