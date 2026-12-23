shader_type canvas_item;
render_mode unshaded, blend_mul;
// Shadows from a light standing in front of the scene, and shafts of sun or moon.

uniform sampler2D mask : filter_nearest, repeat_disable;
uniform sampler2D casters : filter_nearest, repeat_disable;
uniform vec2 scene_size;
uniform vec2 light_at;
uniform vec2 toward; // zero for a point light
uniform float strength;
uniform float softness;

float visibility(vec2 p) {
	float layer_owner = texture(mask, (floor(p) + 0.5) / scene_size).b;
	vec2 delta = length(toward) > 0.1 ? toward * length(scene_size) : light_at - p;
	vec2 across = vec2(-delta.y, delta.x) / max(length(delta), 0.001);
	float blocked = 0.0;
	for (int tap = 0; tap < 3; tap++) {
		float hit = 0.0;
		for (int i = 1; i < 49; i++) {
			float t = float(i) / 49.0;
			vec2 q = p + delta * t + across * (float(tap) - 1.0) * softness * t;
			if (q.x < 0.0 || q.y < 0.0 || q.x >= scene_size.x || q.y >= scene_size.y) {
				continue;
			}
			vec4 other = texture(casters, (floor(q) + 0.5) / scene_size);
			hit = max(hit, abs(other.b - layer_owner) > 0.001 ? other.r : 0.0);
		}
		blocked += hit / 3.0;
	}
	return 1.0 - strength * blocked * 0.96;
}

void fragment() {
	COLOR = vec4(vec3(visibility(floor(UV * scene_size) + 0.5)), 1.0);
}
