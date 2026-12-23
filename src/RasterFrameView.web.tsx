import { useLayoutEffect, useRef } from 'react';
import { Skia, SkiaPictureView, type SkPicture } from '@shopify/react-native-skia';
import { createPictureSlot } from './frameCache.ts';
import { createSkiaFrameRenderer, type FrameRequest } from './skiaFrameRenderer.ts';

// The public web PictureView has an imperative setPicture handle (the native
// class instead exposes nativeId). Keep the platform cast at this boundary.
interface PictureHandle {
  setPicture(picture: SkPicture | null): void;
}
export default function FrameView({ request }: { request: FrameRequest }) {
  const view = useRef<SkiaPictureView>(null);
  const renderer = useRef<ReturnType<typeof createSkiaFrameRenderer> | null>(null);
  const slot = useRef<ReturnType<typeof createPictureSlot<SkPicture>> | null>(null);
  const consumer = useRef<PictureHandle | null>(null);
  if (!slot.current) slot.current = createPictureSlot<SkPicture>();
  useLayoutEffect(() => {
    if (!view.current) return;
    if (request.hasShadows && typeof globalThis.OffscreenCanvas === 'undefined')
      throw new Error('Heavenloom shadows require GPU OffscreenCanvas support.');
    renderer.current ??= createSkiaFrameRenderer(Skia, true);
    const started = performance.now();
    const picture = renderer.current.render(request);
    consumer.current = view.current as unknown as PictureHandle;
    slot.current!.publish(picture, (next) => consumer.current!.setPicture(next));
    // Optional local benchmark observation. Only the harness takes a display
    // snapshot/fence; normal rendering performs no display readback.
    const observer = (
      globalThis as typeof globalThis & { __heavenloomFrameRecorded?: (value: object) => void }
    ).__heavenloomFrameRecorded;
    observer?.({
      ...renderer.current.metrics(),
      preparationMs: request.preparationMs ?? 0,
      started,
      width: request.width,
      height: request.height,
      frameIndex: request.frame.draws.map((draw) => draw.frameIndex),
    });
  }, [request]);
  useLayoutEffect(
    () => () => {
      // Null clears the web view's pictureRef before its queued redraw can run.
      consumer.current?.setPicture(null);
      consumer.current = null;
      slot.current?.dispose();
      renderer.current?.dispose();
      renderer.current = null;
    },
    [],
  );
  return <SkiaPictureView ref={view} style={{ width: request.width, height: request.height }} />;
}
