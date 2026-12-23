import { createRoot } from 'react-dom/client';
import { LoadSkiaWeb } from '@shopify/react-native-skia/lib/module/web';
import wasmUrl from 'canvaskit-wasm/bin/full/canvaskit.wasm?url';

// CanvasKit must be ready before any module that uses Skia is evaluated, so the
// scene is imported afterwards.
await LoadSkiaWeb({ locateFile: () => wasmUrl });
const { App } = await import('./App');
createRoot(document.getElementById('root')!).render(<App />);
