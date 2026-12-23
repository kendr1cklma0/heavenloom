/** Frozen point-light calculation, retained only as a raster reference for eliminating
 * dead point/pattern work. No runtime renderer imports this helper. */
const referenceFalloff = `float radius = max(lights[i].z, 0.001);
    float2 delta = p - lights[i].xy;
    float dist = length(delta);
    float2 direction = float2(cos(shapes[i].y), sin(shapes[i].y));
    float along = dot(delta, direction);
    float across = dot(delta, float2(-direction.y, direction.x));
    float aspect = max(0.05, shapes[i].w);
    float distanceToLight = length(float2(along, across / aspect)) / radius;
    float falloff = pow(max(0.0, 1.0 - distanceToLight), mix(0.8, 2.2, colors[i].a));
    float kind = shapes[i].x;
    float patternSize = max(1.0, patterns[i].x);
    float time = patterns[i].y;
    if (kind > 0.5 && kind < 2.5) {
      float alignment = dist < 0.001 ? 1.0 : along / dist;
      float edge = shapes[i].z;
      falloff *= smoothstep(edge, min(1.0, edge + 0.12), alignment);
      if (kind > 1.5) {
        float leaves = sin(across / patternSize * 2.9 + sin(along / patternSize + time) * 1.7)
          * sin(along / patternSize * 1.9 - time * 0.35);
        falloff *= 0.12 + 0.88 * smoothstep(-0.2, 0.55, leaves);
      }
    } else if (kind > 2.5 && kind < 3.5) {
      float depth = clamp(along / radius, 0.0, 1.0);
      float width = radius * aspect * (0.15 + 0.85 * depth);
      float envelope = max(0.0, 1.0 - abs(across) / max(1.0, width)) * (1.0 - depth);
      float ripple = sin(along / patternSize * 6.283 + time * 2.0 + sin(across / patternSize + time) * 0.7);
      falloff = step(0.0, along) * envelope * smoothstep(0.05, 0.85, ripple);
    } else if (kind > 3.5) {
      float wave = sin(along / patternSize * 2.3 + time) + sin(across / patternSize * 2.7 - time * 0.8);
      falloff *= 0.15 + 0.85 * pow(max(0.0, 1.0 - abs(wave)), 4.0);
    }
    float directional = directions[i].z;
    if (directional > 0.5) falloff = 1.0;
    `;
export function referenceDisplayShader(code: string) {
  const start = code.indexOf('float radius = max(lights[i].z, 0.001);'),
    end = code.indexOf('float visibility = 1.0;', start);
  if (start < 0 || end < 0) throw new Error('Missing point falloff shader markers');
  return code.slice(0, start) + referenceFalloff + code.slice(end);
}
