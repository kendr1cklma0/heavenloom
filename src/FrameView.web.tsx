import { useLayoutEffect, useRef, useState } from 'react';
import { Skia, JsiSkImage, type SkPicture } from '@shopify/react-native-skia';
import { createPictureSlot } from './frameCache.ts';
import { createSkiaFrameRenderer, type FrameRequest } from './skiaFrameRenderer.ts';
import { createCanvasKitGpuApi } from './canvasKitGpuApi.ts';
import RasterFrameView from './RasterFrameView.web.tsx';

type HostPicture = SkPicture & { ref: unknown };
function GpuFrameView({ request }: { request: FrameRequest }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [epoch, setEpoch] = useState(0);
  const host = useRef<{ render(request: FrameRequest): void } | null>(null);
  useLayoutEffect(() => {
    const element = canvas.current!;
    const ck = (globalThis as typeof globalThis & { CanvasKit: any }).CanvasKit;
    const handle = ck.GetWebGLContext(element, { alpha: 1, antialias: 0 });
    const context = ck.MakeWebGLContext(handle);
    if (!context) throw new Error('Heavenloom: WebGL GPU context is unavailable.');
    const api = createCanvasKitGpuApi(ck, Skia, context, (image) => new JsiSkImage(ck, image));
    const renderer = createSkiaFrameRenderer(api, false),
      slot = createPictureSlot<SkPicture>();
    let display: any,
      width = 0,
      height = 0,
      last: SkPicture | undefined,
      active = true;
    const draw = (picture: SkPicture) => {
      display.getCanvas().clear(ck.TRANSPARENT);
      display.getCanvas().save();
      display.getCanvas().scale(devicePixelRatio || 1, devicePixelRatio || 1);
      display.getCanvas().drawPicture((picture as HostPicture).ref);
      display.getCanvas().restore();
      display.flush();
    };
    const size = () => {
      const w = Math.max(1, Math.round(element.clientWidth * (devicePixelRatio || 1))),
        h = Math.max(1, Math.round(element.clientHeight * (devicePixelRatio || 1)));
      if (width === w && height === h) return;
      display?.dispose();
      element.width = width = w;
      element.height = height = h;
      display = ck.MakeOnScreenGLSurface(context, w, h, ck.ColorSpace.SRGB);
      if (!display) throw new Error('Heavenloom: GPU display surface is unavailable.');
    };
    const render = (next: FrameRequest) => {
      if (!active) return;
      size();
      const started = performance.now(),
        picture = renderer.render(next);
      const observer = (
        globalThis as typeof globalThis & { __heavenloomFrameRecorded?: (value: object) => void }
      ).__heavenloomFrameRecorded;
      observer?.({
        ...renderer.metrics(),
        preparationMs: next.preparationMs ?? 0,
        started,
        width: next.width,
        height: next.height,
        frameIndex: next.frame.draws.map((draw) => draw.frameIndex),
      });
      slot.publish(picture, (value) => {
        draw(value);
        last = value;
      });
    };
    host.current = { render };
    const resize = new ResizeObserver(() => {
      if (active) {
        size();
        if (last) draw(last);
      }
    });
    resize.observe(element);
    const lost = (event: Event) => {
      event.preventDefault();
      active = false;
    };
    const restored = () => setEpoch((value) => value + 1);
    element.addEventListener('webglcontextlost', lost);
    element.addEventListener('webglcontextrestored', restored);
    return () => {
      active = false;
      host.current = null;
      resize.disconnect();
      element.removeEventListener('webglcontextlost', lost);
      element.removeEventListener('webglcontextrestored', restored);
      last = undefined;
      slot.dispose();
      renderer.dispose();
      display?.dispose();
      context.releaseResourcesAndAbandonContext();
      context.delete();
      ck.deleteContext(handle);
      ck.MakeWebGLContext(handle);
    };
  }, [epoch]);
  useLayoutEffect(() => {
    host.current?.render(request);
  }, [request, epoch]);
  return (
    <canvas
      ref={canvas}
      aria-label="Scene renderer"
      style={{ display: 'block', width: request.width, height: request.height }}
    />
  );
}
export default function FrameView(props: { request: FrameRequest }) {
  // Explicit profiling mode only.
  const baseline =
    typeof location !== 'undefined' &&
    new URLSearchParams(location.search).get('renderer') === 'cpu-baseline';
  return baseline ? <RasterFrameView {...props} /> : <GpuFrameView {...props} />;
}
