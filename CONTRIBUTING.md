# Contributing

Node 24 or newer runs the TypeScript tests directly.

```sh
npm install
npm run typecheck
npm test
npm run format
```

A few things keep the renderer predictable:

- **Old scenes keep their pixels.** A new feature is an optional field, and leaving it out must give the same bytes as before. Tests compare against frozen reference shaders.
- **One look everywhere.** Native, web and headless share the same shader code. Change it in one place.
- **Nothing scans pixels during playback.** Work that depends on art happens once, when the scene or its images change.
- **No new artwork.** Tests draw their own shapes in code, and so should new examples. The paintings in `examples/shared` have [separate terms](examples/shared/ART-LICENSE.md).

For a visual change, add a before and after image rendered with `npm run example`, and say which hour and scene you used.
