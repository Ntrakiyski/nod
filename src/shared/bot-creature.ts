import type { BotStatus } from './bots';

export type CreaturePixel = readonly [x: number, y: number];

export interface Creature {
  hue: number;
  body: CreaturePixel[];
  shade: CreaturePixel[];
  speckle: CreaturePixel[];
  face: CreaturePixel[];
}

export const creatureGrid = 16;

const shapes: { rows: string[]; eyes: number }[] = [
  {
    eyes: 4,
    rows: [
      '..........',
      '...####...',
      '..######..',
      '.########.',
      '.########.',
      '##########',
      '##########',
      '##########',
      '.########.',
      '..######..',
    ],
  },
  {
    eyes: 5,
    rows: [
      '.....##...',
      '....##....',
      '....#.....',
      '..######..',
      '.########.',
      '.########.',
      '##########',
      '##########',
      '.########.',
      '.##....##.',
    ],
  },
  {
    eyes: 4,
    rows: [
      '.#......#.',
      '.##....##.',
      '.########.',
      '##########',
      '##########',
      '##########',
      '##########',
      '.########.',
      '.########.',
      '..##..##..',
    ],
  },
  {
    eyes: 4,
    rows: [
      '...####...',
      '..######..',
      '.########.',
      '.########.',
      '.########.',
      '.########.',
      '.########.',
      '.########.',
      '.########.',
      '.##.##.##.',
    ],
  },
  {
    eyes: 4,
    rows: [
      '....#.....',
      '....#.....',
      '.########.',
      '.########.',
      '##########',
      '.########.',
      '.########.',
      '.########.',
      '..#....#..',
      '..#....#..',
    ],
  },
  {
    eyes: 5,
    rows: [
      '..######..',
      '.########.',
      '##########',
      '##########',
      '..######..',
      '..######..',
      '..######..',
      '..######..',
      '..######..',
      '...####...',
    ],
  },
];

const hues = [338, 14, 40, 96, 152, 182, 210, 252, 284];

const faces: Record<BotStatus, (y: number) => CreaturePixel[]> = {
  idle: (y) => [
    [3, y],
    [6, y],
    [4, y + 2],
    [5, y + 2],
  ],
  working: (y) => [
    [4, y],
    [7, y],
    [5, y + 2],
    [6, y + 2],
  ],
  needs_you: (y) => [
    [3, y - 1],
    [3, y],
    [6, y - 1],
    [6, y],
    [4, y + 2],
    [5, y + 2],
    [4, y + 3],
    [5, y + 3],
  ],
  failed: (y) => [
    [2, y],
    [3, y],
    [6, y],
    [7, y],
    [3, y + 3],
    [4, y + 2],
    [5, y + 2],
    [6, y + 3],
  ],
};

function hash(seed: string) {
  let value = 0x811c9dc5;
  for (const char of seed) {
    value ^= char.codePointAt(0)!;
    value = Math.imul(value, 0x01000193);
  }
  value ^= value >>> 15;
  value = Math.imul(value, 0x2c1b3c6d);
  value ^= value >>> 12;
  return value >>> 0;
}

export function creature(seed: string, status: BotStatus = 'idle'): Creature {
  const bits = hash(seed);
  const shape = shapes[bits % shapes.length]!;
  const hue = hues[Math.floor(bits / shapes.length) % hues.length]!;
  const mirror = (bits >>> 20) & 1;
  const left = 3;
  const top = 4;
  const at = (x: number, y: number): CreaturePixel => [left + (mirror ? 9 - x : x), top + y];
  const filled = (x: number, y: number) => shape.rows[y]?.[x] === '#';
  const body: CreaturePixel[] = [];
  const shade: CreaturePixel[] = [];
  shape.rows.forEach((row, y) =>
    [...row].forEach((cell, x) => {
      if (cell !== '#') return;
      const edge = !filled(x, y + 1) || !filled(mirror ? x - 1 : x + 1, y);
      (edge && (x + y) % 2 === 0 ? shade : body).push(at(x, y));
    }),
  );
  const taken = new Set([...body, ...shade].map(([x, y]) => `${x},${y}`));
  const speckle: CreaturePixel[] = [];
  let noise = bits;
  for (let y = 0; y < creatureGrid; y++)
    for (let x = 0; x < creatureGrid; x++) {
      if ((x + y) % 2 || taken.has(`${x},${y}`)) continue;
      noise = Math.imul(noise ^ (x * 31 + y * 17), 0x5bd1e995) >>> 0;
      if (noise % 100 < (y > 9 ? 28 : 10)) speckle.push([x, y]);
    }
  const face = faces[status](shape.eyes).map(([x, y]) => at(x, y));
  return { hue, body, shade, speckle, face };
}
