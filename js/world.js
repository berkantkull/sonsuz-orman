// world.js — sonsuz prosedürel orman: chunk üretimi, tile sınıflandırması,
// görsel varyantlar ve zorluk bantları. Entity'den habersizdir.
//
// Gerçekçilik yaklaşımı: hücreler yalnız glif değil, DOLU ARKA PLAN rengi
// taşır. Orman, siyah zemin üstüne saçılmış harfler değil; kesintisiz bir
// renk dokusu (kanopi, su, toprak) olarak görünür.

import { CONFIG } from './config.js';
import { hash2, hash2i, fbm } from './rng.js';

export const T = {
  GRASS: 0, TALL: 1, TREE: 2, WATER: 3, ROCK: 4, PATH: 5,
};

// Temel türler — yalnız geçilebilirlik. Görsel tileVisual()'dan gelir.
export const TILES = [
  { passable: true },   // GRASS
  { passable: true },   // TALL
  { passable: false },  // TREE
  { passable: false },  // WATER
  { passable: false },  // ROCK
  { passable: true },   // PATH
];

const chunks = new Map();
const key = (cx, cy) => cx + ',' + cy;

// Saf sınıflandırıcı: koordinat → temel tür (varyantsız).
function classify(x, y) {
  const S = CONFIG.WORLD_SEED;
  const dist = Math.sqrt(x * x + y * y);

  // Güvenli başlangıç bölgesi: patika haçı, süs ağaçlar, su yok
  if (dist < CONFIG.SAFE_RADIUS) {
    const onCross = (Math.abs(x) <= 4 && Math.abs(y) <= 1) || (Math.abs(y) <= 4 && Math.abs(x) <= 1);
    if (onCross) return T.PATH;
    if (dist >= 4 && hash2(x, y, S ^ 0xABCD) < 0.02) return T.TREE;
    return T.GRASS;
  }

  const treeN = fbm(x * 0.09, y * 0.09, S, 3);
  const waterN = fbm(x * 0.05, y * 0.028, S ^ 0x55AA, 2);   // y ekseninde ezik → yatay göller
  const pathN = fbm(x * 0.045, y * 0.045, S ^ 0x1234, 2);

  if (waterN < 0.30) return T.WATER;
  if (Math.abs(pathN - 0.5) < 0.016) return T.PATH;
  if (treeN > 0.60) return T.TREE;
  if (hash2(x, y, S ^ 0x7777) < 0.015) return T.ROCK;
  if (treeN > 0.48) return T.TALL;
  return T.GRASS;
}

function generateChunk(cx, cy) {
  const size = CONFIG.CHUNK;
  const tiles = new Uint8Array(size * size);
  for (let ly = 0; ly < size; ly++) {
    for (let lx = 0; lx < size; lx++) {
      tiles[ly * size + lx] = classify(cx * size + lx, cy * size + ly);
    }
  }
  return { cx, cy, tiles, canvas: null };
}

export function ensureChunk(cx, cy) {
  const k = key(cx, cy);
  let ch = chunks.get(k);
  if (!ch) {
    ch = generateChunk(cx, cy);
    chunks.set(k, ch);
  }
  return ch;
}

export function getTile(x, y) {
  const size = CONFIG.CHUNK;
  const cx = Math.floor(x / size), cy = Math.floor(y / size);
  const ch = ensureChunk(cx, cy);
  return ch.tiles[(y - cy * size) * size + (x - cx * size)];
}

export function isPassable(x, y) {
  return TILES[getTile(x, y)].passable;
}

// --- Görsel katman ---
// Deterministik: aynı hücre her zaman aynı görünür. Arka plan rengi gürültüyle
// kademeli değişir (doğal doku); glif renkleri küçük sabit paletlerden seçilir
// ki glif önbelleği şişmesin.

const hexc = (c) => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

const GRASS_DARK = [20, 38, 16], GRASS_LIGHT = [40, 62, 26];
const PATH_DARK = [52, 40, 26], PATH_LIGHT = [74, 58, 36];
const FLOWERS = ['#f0d45a', '#e8708e', '#f2f2f2', '#a48aef'];

// Suyun kıyıya uzaklığı (0 = kıyı, 3 = derin) — renk derinliği için
function waterDepth(x, y) {
  for (let r = 1; r <= 3; r++) {
    for (let d = -r; d <= r; d++) {
      if (getTile(x + d, y - r) !== T.WATER || getTile(x + d, y + r) !== T.WATER ||
          getTile(x - r, y + d) !== T.WATER || getTile(x + r, y + d) !== T.WATER) return r - 1;
    }
  }
  return 3;
}

function grassBg(x, y, h) {
  const n = fbm(x * 0.07, y * 0.07, CONFIG.WORLD_SEED ^ 0x9E21, 3);
  const c = mixc(GRASS_DARK, GRASS_LIGHT, Math.max(0, Math.min(1, (n - 0.3) * 2.2)));
  const j = (h - 0.5) * 6;   // hücre başına hafif titreşim — düz dolgu hissini kırar
  return hexc([c[0] + j, c[1] + j, c[2] + j * 0.5]);
}

export function tileVisual(x, y, base) {
  const h = hash2(x, y, CONFIG.WORLD_SEED ^ 0x0DDB);
  const h2 = hash2(x, y, CONFIG.WORLD_SEED ^ 0x51A7);

  if (base === T.GRASS) {
    const bg = grassBg(x, y, h);
    if (h2 < 0.012) return { ch: '*', fg: FLOWERS[Math.floor(h * 4)], bg };            // çiçek
    if (h < 0.12) return { ch: ',', fg: '#3c5f2c', bg };
    if (h < 0.20) return { ch: '\'', fg: '#46693a', bg };
    if (h < 0.24) return { ch: '.', fg: '#3c5f2c', bg };
    return { ch: '', fg: '#3c5f2c', bg };
  }

  if (base === T.TALL) {
    return { ch: h < 0.7 ? '"' : ',', fg: h2 < 0.5 ? '#5a9a42' : '#4c8a38', bg: grassBg(x, y, h) };
  }

  if (base === T.TREE) {
    // Sık ormanın içi koyu kanopi, kenarı parlak yapraklar — derinlik hissi
    let n = 0;
    if (getTile(x + 1, y) === T.TREE) n++;
    if (getTile(x - 1, y) === T.TREE) n++;
    if (getTile(x, y + 1) === T.TREE) n++;
    if (getTile(x, y - 1) === T.TREE) n++;
    const ch = h < 0.55 ? '♣' : '♠';
    if (h2 < 0.05) return { ch, fg: '#b0a83a', bg: '#1e2a10' };                        // sonbahar ağacı
    if (n === 4) return { ch, fg: h2 < 0.5 ? '#245a2a' : '#2a6630', bg: hexc([9 + h * 6, 24 + h * 8, 11]) };
    if (n >= 2) return { ch, fg: '#3a8a40', bg: hexc([13 + h * 5, 32 + h * 8, 14]) };
    return { ch, fg: '#55b85a', bg: hexc([18, 40 + h * 8, 18]) };                        // tek başına ağaç
  }

  if (base === T.WATER) {
    const d = waterDepth(x, y);
    const bgs = ['#2c6688', '#1f5276', '#174264', '#11344f'];
    const bg = bgs[d];
    if (d === 0) return { ch: h < 0.45 ? '≈' : '~', fg: '#a8dcf0', bg };                 // kıyı köpüğü
    if (h < 0.16) return { ch: '~', fg: d >= 2 ? '#3a74a0' : '#5592bd', bg };
    return { ch: '', fg: '#5592bd', bg };
  }

  if (base === T.ROCK) {
    return { ch: h < 0.6 ? '▲' : '●', fg: h2 < 0.5 ? '#a8b0b8' : '#8e979f', bg: '#262c30' };
  }

  // PATH — toprak yol, renk dalgalanması + çakıllar
  const n = fbm(x * 0.15, y * 0.15, CONFIG.WORLD_SEED ^ 0x7A7, 2);
  const bg = hexc(mixc(PATH_DARK, PATH_LIGHT, n));
  if (h < 0.22) return { ch: '·', fg: '#8a7250', bg };
  if (h < 0.28) return { ch: '.', fg: '#7a6444', bg };
  return { ch: '', fg: '#8a7250', bg };
}

// Işık/görüş hesabı için: bu hücre görüşü keser mi?
export function blocksSight(x, y) {
  const t = getTile(x, y);
  return t === T.TREE || t === T.ROCK;
}

// Kameradan çok uzak chunk'ları at (yeniden üretim ucuz, deterministik).
export function pruneChunks(camCx, camCy, keepDist = 4) {
  for (const [k, ch] of chunks) {
    if (Math.abs(ch.cx - camCx) > keepDist || Math.abs(ch.cy - camCy) > keepDist) {
      chunks.delete(k);
    }
  }
}

export function chunkCount() { return chunks.size; }

// Zorluk bandı — spawn'dan uzaklaştıkça artar
export function difficultyBand(x, y) {
  return Math.floor(Math.sqrt(x * x + y * y) / CONFIG.BAND_SIZE);
}

// Chunk'a ait deterministik tohum (spawn çeşitliliği için)
export function chunkSeed(cx, cy) {
  return hash2i(cx, cy, CONFIG.WORLD_SEED ^ 0x5EED);
}
