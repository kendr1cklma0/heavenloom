import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFrameCache, createPictureSlot } from '../src/frameCache.ts';

test('image generations remain leased across arbitrarily delayed recordings', () => {
  let created = 0,
    destroyed = 0;
  const cache = createFrameCache<{ disposed: boolean; id: number }>((value) => {
    assert.equal(value.disposed, false);
    value.disposed = true;
    destroyed++;
  });
  const pending: ReturnType<typeof cache.acquire>[] = [];
  for (let frame = 0; frame < 2000; frame++) {
    const lease = cache.acquire(String(frame % 11), () => ({ disposed: false, id: ++created }));
    pending.push(lease);
    // A recorder may lag by many generations, not just a fixed double buffer.
    for (const draw of pending)
      assert.equal(draw.value.disposed, false, 'a disposed image was handed to a draw');
    if (pending.length > 31) pending.splice(frame % pending.length, 1)[0].release();
    if (frame % 29 === 0) cache.dispose();
  }
  cache.dispose();
  assert.ok(destroyed < created, 'in-flight recordings retain retired resources');
  for (const draw of pending) {
    assert.equal(draw.value.disposed, false);
    draw.release();
    draw.release();
  }
  assert.equal(destroyed, created, 'each generation is disposed once after its last lease');
});

test('failed cache replacement preserves its previous generation', () => {
  const disposed: number[] = [],
    cache = createFrameCache<number>((value) => disposed.push(value));
  cache.acquire('a', () => 1).release();
  assert.throws(() =>
    cache.acquire('b', () => {
      throw new Error('allocation failed');
    }),
  );
  const lease = cache.acquire('a', () => {
    throw new Error('lost cache');
  });
  assert.equal(lease.value, 1);
  assert.deepEqual(disposed, []);
  lease.release();
  cache.dispose();
  assert.deepEqual(disposed, [1]);
});

test('the picture consumer accepts the replacement before its predecessor is retired', () => {
  let active: { disposed: boolean; dispose(): void } | undefined;
  const slot = createPictureSlot<NonNullable<typeof active>>();
  const make = () => ({
    disposed: false,
    dispose() {
      assert.notEqual(active, this);
      this.disposed = true;
    },
  });
  const first = make();
  slot.publish(first, (picture) => {
    active = picture;
  });
  const failed = make();
  assert.throws(() =>
    slot.publish(failed, () => {
      throw new Error('uncommitted');
    }),
  );
  assert.equal(first.disposed, false);
  assert.equal(failed.disposed, true);
  for (let i = 0; i < 500; i++) {
    slot.publish(make(), (picture) => {
      assert.equal(active!.disposed, false);
      active = picture;
    });
    assert.equal(active!.disposed, false);
  }
  const last = active!;
  active = undefined;
  slot.dispose();
  slot.dispose();
  assert.equal(last.disposed, true, 'final picture is released without waiting for GC');
  const remounted = make();
  slot.publish(remounted, (picture) => {
    active = picture;
  });
  active = undefined;
  slot.dispose();
  assert.equal(remounted.disposed, true, 'a preserved view can publish again after cleanup');
});
