/** A cache reference and every in-flight recording own separate leases.
 * Retiring a generation drops only the cache reference, never a draw's lease.
 * There is no frame-count grace period: any number of delayed recordings work. */
export function createFrameCache<T>(destroy: (value: T) => void) {
  'worklet';
  let current: { key: string; value: T; refs: number } | undefined;
  const release = (entry: NonNullable<typeof current>) => {
    entry.refs--;
    if (entry.refs === 0) destroy(entry.value);
  };
  return {
    acquire(key: string, create: () => T) {
      if (current?.key !== key) {
        // Construct before retiring: a failed replacement leaves the cache valid.
        const next = { key, value: create(), refs: 1 };
        const previous = current;
        current = next;
        if (previous) release(previous);
      }
      const entry = current!;
      entry.refs++;
      let active = true;
      return {
        value: entry.value,
        release() {
          if (active) {
            active = false;
            release(entry);
          }
        },
      };
    },
    dispose() {
      const previous = current;
      current = undefined;
      if (previous) release(previous);
    },
  };
}

/** A published picture is kept until its consumer has synchronously accepted
 * its replacement. Unlike an ImageShader display list, a recorded SkPicture
 * already owns native references to its shaders/images, independent of their
 * JS handles. Web's view also holds the current JS picture wrapper. */
export function createPictureSlot<T extends { dispose(): void }>() {
  let current: T | undefined;
  return {
    publish(next: T, accept: (picture: T) => void) {
      try {
        accept(next);
      } catch (error) {
        next.dispose();
        throw error;
      }
      const previous = current;
      current = next;
      previous?.dispose();
    },
    /** The consumer must first detach the picture/stop redraws. Native draw
     * commands retain their own references; JS finalization is not required. */
    dispose() {
      const previous = current;
      current = undefined;
      previous?.dispose();
    },
  };
}
