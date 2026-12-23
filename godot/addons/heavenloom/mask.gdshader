shader_type canvas_item;
render_mode unshaded, blend_disabled;
// Red: casts shadows. Green: glows by itself. Blue: which layer this pixel belongs to.

uniform sampler2D emission : filter_nearest, repeat_disable;
uniform float emissive;
uniform float layer_owner;
uniform float caster;
uniform float coverage;

void fragment() {
	if (texture(TEXTURE, UV).a <= 0.0 || coverage <= 0.0) {
		discard;
	}
	COLOR = vec4(caster * coverage, emissive * texture(emission, UV).a * coverage, layer_owner / 255.0, 1.0);
}
