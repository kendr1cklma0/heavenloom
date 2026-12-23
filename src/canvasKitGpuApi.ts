import type {
  Skia as SkiaApi,
  SkImage,
  SkSurface,
  SkRect,
  SkPaint,
  SkCanvas,
} from '@shopify/react-native-skia';
/** One CanvasKit GrDirectContext owns the visible surface AND every scene and
 * shadow render target. The small structural bridge keeps RN Skia's shader,
 * image and picture API; only offscreen allocation/canvas calls are adapted.
 * No readPixels, encode/decode, raster surface or cross-context image transfer. */
export function createCanvasKitGpuApi(
  ck: any,
  skia: typeof SkiaApi,
  context: any,
  wrapImage: (image: any) => SkImage,
): typeof SkiaApi {
  const surface = (width: number, height: number): SkSurface => {
    const raw = ck.MakeRenderTarget(context, {
      width,
      height,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Premul,
      colorSpace: ck.ColorSpace.SRGB,
    });
    if (!raw) throw new Error('Heavenloom: GPU scene target is unavailable.');
    const canvas = raw.getCanvas();
    // Public web host objects carry their CanvasKit handle in ref. This is the
    // single platform boundary; shared render/cache code only sees Skia types.
    const adapter = {
      clear(color: Float32Array) {
        canvas.clear(color);
      },
      drawRect(rect: SkRect, paint: SkPaint) {
        canvas.drawRect(
          ck.XYWHRect(rect.x, rect.y, rect.width, rect.height),
          (paint as unknown as { ref: unknown }).ref,
        );
      },
    } as unknown as SkCanvas;
    return {
      getCanvas() {
        return adapter;
      },
      flush() {
        raw.flush();
      },
      makeImageSnapshot(rect?: SkRect) {
        return wrapImage(
          raw.makeImageSnapshot(rect ? ck.XYWHRect(rect.x, rect.y, rect.width, rect.height) : undefined),
        );
      },
      width() {
        return width;
      },
      height() {
        return height;
      },
      dispose() {
        raw.dispose();
      },
    } as SkSurface;
  };
  return { ...skia, Surface: { ...skia.Surface, Make: surface, MakeOffscreen: surface } };
}
