import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const extensions = ['.web.tsx', '.web.ts', '.web.js', '.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'];

export default defineConfig({
  plugins: [
    react(),
    {
      // Vite only watches this folder. Notice new scenes in ../shared as well.
      name: 'watch-shared-scenes',
      configureServer: (server) =>
        void server.watcher.add(fileURLToPath(new URL('../shared', import.meta.url))),
    },
  ],
  // React Native Skia was written for Metro, so Vite needs a few hints: use
  // the web build of React Native, prefer *.web.js files, and provide `global`.
  define: { global: 'globalThis' },
  resolve: {
    alias: [
      {
        find: 'react-native/Libraries/Image/AssetRegistry',
        replacement: 'react-native-web/dist/modules/AssetRegistry',
      },
      { find: /^react-native$/, replacement: 'react-native-web' },
      // Skia can animate with Reanimated on phones. This page keeps its own clock.
      {
        find: /^react-native-reanimated$/,
        replacement: fileURLToPath(new URL('./src/noReanimated.js', import.meta.url)),
      },
    ],
    extensions,
    // The shared example art sits outside this folder and Heavenloom is linked
    // from the repository, so always use the copies installed here.
    dedupe: ['heavenloom', 'react', 'react-dom', 'react-native-web', '@shopify/react-native-skia'],
  },
  // The shared scenes sit next to this folder.
  server: {
    fs: { allow: ['../..'] },
    // Read a scene once the editor has finished saving it.
    watch: { awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 30 } },
  },
  build: { target: 'es2022' },
  // `vite dev` bundles dependencies separately and needs the same file order.
  optimizeDeps: { rolldownOptions: { resolve: { extensions } } },
});
