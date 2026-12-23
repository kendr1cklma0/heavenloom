# Changelog

## Unreleased

- Heavenloom for Godot 4: an experimental addon that opens the same scenes, with clouds, leaf light and height images. See `godot/`.

## 0.1.0

First public release.

- Scene format version 1: sprite assets, instances, lights and ambient light as plain JSON, with validation that names the exact bad field.
- Point lights, sun and moon, light through roofs and windows, cast shadows, rim light, dust and haze.
- Cloud shadows and light falling through leaves.
- A step-by-step tutorial, and a guide to using it with game engines.
- Relief lighting: a height image lets a flat painting throw shadows that follow the sun and moon.
- Day, dusk and night in one scene, driven by a single hour value.
- One set of shaders for React Native Skia (iOS and web) and for headless rendering with CanvasKit.
