// The example art: every image is a handful of rectangles drawn in code, so the
// repository ships no third-party artwork. Replace these with your own PNGs.
import { selectionFromPixels } from 'heavenloom';

export const WIDTH = 256;
export const HEIGHT = 144;
const FLOOR = 104;

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** Stable pseudo-random value in 0..1 for one pixel or tile. */
function grain(x, y, seed = 0) {
  let n = Math.imul(x + 31 * seed, 374761393) ^ Math.imul(y + 17 * seed, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 2 ** 32;
}

class Pixels {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
  }
  /** `light` multiplies the color: .9 is a little darker, 1.1 a little lighter. */
  dot(x, y, hex, light = 1) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const rgb = channels(hex).map((value) => Math.max(0, Math.min(255, Math.round(value * light))));
    this.data.set([...rgb, 255], (y * this.width + x) * 4);
  }
  box(x, y, width, height, hex, light = () => 1) {
    for (let j = y; j < y + height; j++) for (let i = x; i < x + width; i++) this.dot(i, j, hex, light(i, j));
  }
}

function sky(bands, stars) {
  const image = new Pixels(WIDTH, HEIGHT);
  bands.forEach((color, i) => image.box(0, i * 13, WIDTH, HEIGHT - i * 13, color));
  if (stars)
    for (let i = 0; i < 46; i++)
      image.dot(Math.floor(grain(i, 1) * WIDTH), Math.floor(grain(i, 2) * 74), i % 5 ? '#8fa3d8' : '#e8eeff');
  return image;
}

function hills() {
  const image = new Pixels(WIDTH, HEIGHT);
  for (let x = 0; x < WIDTH; x++) {
    const far = Math.round(62 + 7 * Math.sin(x / 25) + 3 * Math.sin(x / 9));
    const near = Math.round(76 + 5 * Math.sin(x / 17 + 2) + 2 * Math.sin(x / 5));
    image.box(x, far, 1, FLOOR - far, '#71889a');
    image.box(x, near, 1, FLOOR - near, '#4f6f63');
  }
  return image;
}

function street() {
  const image = new Pixels(WIDTH, HEIGHT);
  // Cobbles: rows grow toward the viewer.
  for (let y = FLOOR, row = 0; y < HEIGHT; row++) {
    const height = 4 + row;
    const width = 9 + row * 2;
    for (let x = -((row % 2) * (width >> 1)), i = 0; x < WIDTH; x += width, i++) {
      const tone = 0.9 + 0.2 * grain(i, row, 5);
      image.box(x, y, width, height, '#5b5450');
      image.box(x + 1, y, width - 1, height - 1, '#8d8379', () => tone);
      image.box(x + 1, y, width - 2, 1, '#a59a8d', () => tone);
    }
    y += height;
  }
  // Garden wall.
  for (let row = 0; row < 5; row++)
    for (let x = 116 - (row % 2) * 7, i = 0; x < WIDTH; x += 14, i++) {
      image.box(Math.max(116, x), 80 + row * 5, 14, 5, '#5f6063');
      image.box(Math.max(116, x + 1), 80 + row * 5, 13, 4, '#8b8a86', () => 0.88 + 0.22 * grain(i, row, 9));
    }
  image.box(114, 77, WIDTH - 114, 4, '#a19e96');
  image.box(114, 80, WIDTH - 114, 1, '#55565a');
  // House: plaster, timber, roof, door and window.
  image.box(0, 36, 112, FLOOR - 36, '#c9b494', (x, y) => 0.95 + 0.07 * grain(x >> 2, y >> 1, 3));
  image.box(0, 96, 114, 8, '#7d7872', (x) => 0.9 + 0.18 * grain(Math.floor(x / 9), 1, 4));
  for (const x of [0, 58, 108]) image.box(x, 36, 4, 60, '#5d412f');
  for (const y of [36, 80]) image.box(0, y, 112, 3, '#5d412f');
  for (let row = 0; row < 7; row++)
    for (let x = -(row % 2) * 4; x < 118 - (6 - row) * 2; x += 8) {
      image.box(x, 9 + row * 4, 8, 4, '#6e3b35');
      image.box(x + 1, 9 + row * 4, 7, 3, '#a4574a', () => 0.88 + 0.24 * grain(x, row, 7));
    }
  image.box(0, 37, 112, 2, '#4a3428');
  image.box(72, 62, 24, 42, '#4a3428');
  image.box(74, 64, 20, 40, '#8a5a38', (x) => ((x - 74) % 5 ? 1 : 0.7));
  image.box(90, 84, 2, 2, '#e0b560');
  image.box(18, 48, 30, 25, '#5d412f');
  for (const [x, y] of [
    [20, 50],
    [34, 50],
    [20, 61],
    [34, 61],
  ])
    image.box(x, y, 12, 10, '#e4c98a');
  return image;
}

function tree() {
  const image = new Pixels(WIDTH, HEIGHT);
  for (let y = 10; y < FLOOR; y++) {
    const flare = Math.max(0, y - 94) >> 1;
    image.box(214 - flare, y, 14 + flare * 2, 1, '#5b4634', (x) => {
      const bark = 0.85 + 0.3 * grain(x, y >> 2, 8);
      return x < 217 - flare ? bark * 1.2 : bark;
    });
  }
  for (const [cx, cy, radius] of [
    [222, 6, 34],
    [190, 2, 22],
    [250, 12, 24],
    [168, -4, 14],
  ])
    for (let y = 0; y < cy + radius; y++)
      for (let x = cx - radius; x < cx + radius; x++) {
        const distance = Math.hypot(x - cx, (y - cy) * 1.25) / radius;
        const clump = grain(x >> 2, y >> 1, 6);
        if (distance < 0.72 + clump * 0.28)
          image.dot(x, y, clump > 0.6 ? '#6f9452' : clump > 0.3 ? '#557a45' : '#40613b');
      }
  return image;
}

const LAMP = { width: 24, height: 74 };
const GLASS = [8, 12, 8, 10];
function lamp() {
  const image = new Pixels(LAMP.width, LAMP.height);
  image.box(11, 24, 3, 48, '#3c4048', (x) => (x === 11 ? 1.5 : 1));
  image.box(8, 70, 9, 4, '#3c4048', (x, y) => (y === 70 ? 1.5 : 1));
  image.box(6, 22, 12, 2, '#3c4048');
  image.box(6, 11, 12, 12, '#3c4048');
  image.box(...GLASS, '#ffd98c', (x, y) => (Math.abs(x - 11.5) < 2 && y > 14 && y < 21 ? 1.1 : 0.88));
  image.box(7, 9, 10, 2, '#50555f');
  image.box(9, 7, 6, 2, '#50555f');
  image.box(11, 5, 2, 2, '#50555f');
  return image;
}
/** Same layout as lamp(): white where the art glows by itself. */
function lampGlow() {
  const image = new Pixels(LAMP.width, LAMP.height);
  image.box(...GLASS, '#ffffff');
  return image;
}

const WALKER = { width: 24, height: 42 };
/** Two frames side by side; the second one breathes out by a pixel. */
function walker() {
  const image = new Pixels(WALKER.width * 2, WALKER.height);
  for (const frame of [0, 1]) {
    const left = frame * WALKER.width;
    const top = frame;
    image.box(left + 8, 37, 3, 5, '#3a2f2c');
    image.box(left + 13, 37, 3, 5, '#3a2f2c');
    for (let y = 14 + top; y < 38; y++) {
      const half = 4 + Math.floor((y - 14) / 5);
      image.box(left + 12 - half, y, half * 2, 1, '#3f6f8f', (x) => {
        const fold = (x - left + (y >> 3)) % 4 === 0 ? 0.8 : 1;
        return x < left + 13 - half ? 1.3 * fold : fold;
      });
    }
    image.box(left + 7, 15 + top, 10, 3, '#c8583f');
    image.box(left + 15, 17 + top, 2, 8, '#c8583f');
    image.box(left + 8, 6 + top, 8, 9, '#e9b98f');
    image.box(left + 7, 3 + top, 10, 5, '#4a3028');
    image.box(left + 7, 7 + top, 2, 5, '#4a3028');
    image.box(left + 13, 10 + top, 1, 2, '#2a1e1c');
  }
  return image;
}

const CRATE = { width: 18, height: 16 };
function crate() {
  const image = new Pixels(CRATE.width, CRATE.height);
  image.box(0, 0, 18, 16, '#5a3f2a');
  image.box(1, 1, 16, 14, '#a87a4c', (x, y) => (y % 5 === 0 ? 0.7 : 0.94 + 0.12 * grain(x >> 2, y, 2)));
  image.box(1, 1, 3, 14, '#c0905c');
  image.box(14, 1, 3, 14, '#c0905c');
  return image;
}

/** Image key -> `{ width, height, data }` with straight-alpha RGBA bytes. */
export function createImages() {
  return {
    'sky-day': sky(['#6fa8d6', '#7fb4dc', '#93c2e2', '#a8d0e6', '#c0dde8', '#d6e8e6']),
    'sky-dusk': sky(['#4b4a86', '#6d5490', '#965f8f', '#c37284', '#e08d74', '#f0b078']),
    'sky-night': sky(['#0d1430', '#111a3b', '#162145', '#1c2a50', '#24345c', '#2c3f68'], true),
    hills: hills(),
    street: street(),
    tree: tree(),
    lamp: lamp(),
    'lamp-glow': lampGlow(),
    walker: walker(),
    crate: crate(),
  };
}

/** One full-size image, drawn from its top-left corner. */
const layer = (image) => ({
  sourceSize: { width: WIDTH, height: HEIGHT },
  pivot: { x: 0, y: 0 },
  frames: [
    {
      image,
      rect: { x: 0, y: 0, width: WIDTH, height: HEIGHT },
      trim: { x: 0, y: 0 },
      durationMs: 1000,
      ...(image === 'street' ? { anchors: { window: { x: 33, y: 61 } } } : {}),
    },
  ],
});

/** Leaf light lands on the road below the tree, and on anyone standing there. */
function dappledArea() {
  const mask = new Uint8Array(WIDTH * HEIGHT);
  for (let y = FLOOR; y < HEIGHT; y++) mask.fill(255, y * WIDTH + 116, (y + 1) * WIDTH);
  return selectionFromPixels(WIDTH, HEIGHT, mask);
}

/** Plain JSON data: `JSON.stringify` it, edit it, load it back with `parseScene`. */
export function createScene() {
  return {
    heavenloom: 1,
    id: 'street-corner',
    size: { width: WIDTH, height: HEIGHT },
    hour: 12,
    ambient: {
      day: { color: '#ffffff', intensity: 0.72 },
      dusk: { color: '#e2b3a6', intensity: 0.62 },
      night: { color: '#8199d6', intensity: 0.4 },
    },
    assets: {
      'sky-day': layer('sky-day'),
      'sky-dusk': layer('sky-dusk'),
      'sky-night': layer('sky-night'),
      hills: layer('hills'),
      street: layer('street'),
      tree: layer('tree'),
      lamp: {
        sourceSize: LAMP,
        pivot: { x: 12, y: 74 },
        frames: [
          {
            image: 'lamp',
            emissiveImage: 'lamp-glow',
            rect: { x: 0, y: 0, ...LAMP },
            trim: { x: 0, y: 0 },
            durationMs: 1000,
            anchors: { flame: { x: 12, y: 17 } },
          },
        ],
      },
      walker: {
        sourceSize: WALKER,
        pivot: { x: 12, y: 42 },
        frames: [0, 1].map((frame) => ({
          image: 'walker',
          rect: { x: frame * WALKER.width, y: 0, ...WALKER },
          trim: { x: 0, y: 0 },
          durationMs: 700,
        })),
      },
      crate: {
        sourceSize: CRATE,
        pivot: { x: 9, y: 16 },
        frames: [{ image: 'crate', rect: { x: 0, y: 0, ...CRATE }, trim: { x: 0, y: 0 }, durationMs: 1000 }],
      },
    },
    instances: [
      ...['day', 'dusk', 'night'].map((time) => ({
        id: `sky-${time}`,
        asset: `sky-${time}`,
        x: 0,
        y: 0,
        z: 0,
        time,
        lit: false,
        castShadow: false,
      })),
      { id: 'hills', asset: 'hills', x: 0, y: 0, z: 1, castShadow: false },
      { id: 'street', asset: 'street', x: 0, y: 0, z: 2, castShadow: false },
      { id: 'tree', asset: 'tree', x: 0, y: 0, z: 3, castShadow: false },
      { id: 'crate', asset: 'crate', x: 196, y: 114, z: 4 },
      { id: 'lamp', asset: 'lamp', x: 124, y: 116, z: 5 },
      { id: 'walker', asset: 'walker', x: 160, y: 126, z: 6 },
    ],
    lights: [
      {
        id: 'sun',
        type: 'directional',
        color: '#ffe5b4',
        intensity: 0.45,
        softness: 0.5,
        angle: 290,
        elevation: 45,
        cycle: 'sun',
        shadows: true,
        affects: ['hills', 'street', 'tree', 'crate', 'lamp', 'walker'],
        canopy: { openness: 0.55, scale: 5, floorY: FLOOR, area: dappledArea() },
      },
      {
        id: 'moon',
        type: 'directional',
        color: '#a9c0ff',
        intensity: 0.22,
        softness: 0.5,
        angle: 250,
        elevation: 50,
        cycle: 'moon',
      },
      {
        id: 'lamp-light',
        type: 'point',
        instance: 'lamp',
        anchor: 'flame',
        color: '#ffb25c',
        intensity: 1.35,
        radius: 120,
        softness: 0.55,
        flicker: 0.12,
        time: 'night',
        shadows: true,
        // Far scenery stays dark: a lamp should not reach the hills.
        affects: ['street', 'tree', 'crate', 'lamp', 'walker'],
      },
      {
        id: 'window-light',
        type: 'point',
        instance: 'street',
        anchor: 'window',
        color: '#ffc070',
        intensity: 0.8,
        radius: 44,
        softness: 0.6,
        time: 'night',
      },
    ],
    post: { vignette: 0.15, rim: 0.6, shadowStrength: 0.6 },
  };
}
