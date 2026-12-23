import { useLayoutEffect, useRef } from 'react';
import { Skia, SkiaPictureView, type SkPicture } from '@shopify/react-native-skia';
import { runOnUI } from 'react-native-reanimated';
import { createSkiaFrameRenderer, type FrameRequest } from './skiaFrameRenderer.ts';

// These objects are created, used and destroyed exclusively on the UI runtime.
// Ganesh's MetalContext is thread-local: a JS-thread MakeOffscreen snapshot
// cannot be sampled directly by the on-screen UI context.
const { SkiaViewApi } = globalThis as typeof globalThis & {
  SkiaViewApi: { setJsiProperty(id: number, name: string, picture: SkPicture): void };
};
type RuntimeState = typeof globalThis & {
  __heavenloomRenderers?: Record<number, ReturnType<typeof createSkiaFrameRenderer>>;
};
function renderNativeFrame(id: number, request: FrameRequest) {
  'worklet';
  const runtime = globalThis as RuntimeState;
  const renderers = (runtime.__heavenloomRenderers ??= {});
  const renderer = (renderers[id] ??= createSkiaFrameRenderer(Skia, false));
  const picture = renderer.render(request);
  try {
    // Native setJsiProperty takes a native sk_sp<SkPicture> reference before
    // returning. It also retains in-flight draws during a concurrent swap.
    SkiaViewApi.setJsiProperty(id, 'picture', picture);
  } finally {
    picture.dispose();
  }
}
function disposeNativeRenderer(id: number) {
  'worklet';
  const renderers = (globalThis as RuntimeState).__heavenloomRenderers;
  if (renderers?.[id]) {
    renderers[id].dispose();
    delete renderers[id];
  }
  // The view owns its last native picture until it replaces it or is torn
  // down (including exit animations). Cache JS handles are independent.
}
export default function FrameView({ request }: { request: FrameRequest }) {
  const view = useRef<SkiaPictureView>(null);
  useLayoutEffect(() => {
    if (view.current) runOnUI(renderNativeFrame)(view.current.nativeId, request);
  }, [request]);
  useLayoutEffect(() => {
    const id = view.current?.nativeId;
    return () => {
      if (id !== undefined) runOnUI(disposeNativeRenderer)(id);
    };
  }, []);
  return (
    <SkiaPictureView
      {...{ colorSpace: 'srgb' }}
      ref={view}
      style={{ width: request.width, height: request.height }}
    />
  );
}
