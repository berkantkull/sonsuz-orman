// renderer.js — glyph atlas + chunk zemin cache'i ile canvas render.
// Performans ilkesi: ana frame'de fillText YOK (yalnızca az sayıda isim
// etiketi için); her şey önceden çizilmiş glif canvas'larından drawImage.
//
// Gerçekçilik katmanları:
//  - Zemin: hücre başına kademeli renk (chunk başına bir kez çizilir)
//  - Işık: ormanın loşluğu + şövalyenin titreyen meşalesi; ağaç/kaya arkası
//    gölgede kalır (görüş hesabı). Işık haritası hücre başına 1 pikselle
//    hesaplanıp yumuşatılarak büyütülür — pürüzsüz ışık geçişleri.
//  - Figürler: koyu konturlu çok karakterli sprite'lar, ayak altı gölge,
//    gidilen yöne bakar.

import { CONFIG } from './config.js';
import { ensureChunk, tileVisual, blocksSight, T } from './world.js';
import { hash2 } from './rng.js';
import { knightSprite, KNIGHT_LOOKS } from './sprites.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Sprite aynalanırken yön bildiren karakterler de dönmeli
const MIRROR = {
  '<': '>', '>': '<', '(': ')', ')': '(', '[': ']', ']': '[', '/': '\\', '\\': '/',
  '▌': '▐', '▐': '▌', '►': '◄', '◄': '►',
};

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cols = 60;
    this.rows = 24;
    this.cellW = 10;   // CSS px — font ölçümünden gelir
    this.cellH = 20;
    this.cw = 20;      // device px hücre adımı (cellW * dpr, yuvarlanmış)
    this.chh = 40;
    this.glyphs = new Map();   // "karakter|ön|arka|kontur" -> offscreen canvas
    this.camX = 0;             // görünür alanın sol üstü (tile, float)
    this.camY = 0;
    this.lightCanvas = document.createElement('canvas');
    this.lightCtx = null;
    this.lightImg = null;
    this.fov = null;           // { cx, cy, R, data } — oyuncu hücresinden görünenler
    this.fireflies = [];
    for (let i = 0; i < 18; i++) {
      this.fireflies.push({
        ph: hash2(i, 1, 77) * Math.PI * 2,
        sp: 0.12 + hash2(i, 2, 77) * 0.22,
        ax: 8 + hash2(i, 3, 77) * 20,
        ay: 5 + hash2(i, 4, 77) * 10,
        ox: (hash2(i, 5, 77) - 0.5) * 34,
        oy: (hash2(i, 6, 77) - 0.5) * 18,
      });
    }
  }

  async init() {
    await document.fonts.ready;
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = `${CONFIG.FONT_SIZE}px ${CONFIG.FONT_STACK}`;
    this.cellW = Math.ceil(probe.measureText('M').width);
    this.cellH = Math.ceil(CONFIG.FONT_SIZE * 1.2);
    this.cw = Math.ceil(this.cellW * this.dpr);
    this.chh = Math.ceil(this.cellH * this.dpr);
    this.labelFont = `bold ${Math.round(12 * this.dpr)}px ${CONFIG.FONT_STACK}`;
    this.resize();
  }

  resize() {
    const wrap = this.canvas.parentElement;
    if (!wrap) return;
    this.cols = clamp(Math.floor(wrap.clientWidth / this.cellW), CONFIG.GRID.minCols, CONFIG.GRID.maxCols);
    this.rows = clamp(Math.floor(wrap.clientHeight / this.cellH), CONFIG.GRID.minRows, CONFIG.GRID.maxRows);
    const w = this.cols * this.cellW, h = this.rows * this.cellH;
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.ctx = this.canvas.getContext('2d');
    // Işık haritası: görünür alan + 1 hücre kenar payı, hücre başına 1 piksel
    this.lightCanvas.width = this.cols + 3;
    this.lightCanvas.height = this.rows + 3;
    this.lightCtx = this.lightCanvas.getContext('2d');
    this.lightImg = this.lightCtx.createImageData(this.cols + 3, this.rows + 3);
  }

  // Glif: karakter + ön plan + (isteğe bağlı) dolu arka plan.
  // outline: koyu dış kontur + kalınlaştırma — figürler her zeminde okunur.
  glyph(ch, fg, bg, outline) {
    const k = ch + '|' + fg + '|' + (bg || '') + (outline ? '|o' : '');
    let g = this.glyphs.get(k);
    if (!g) {
      g = document.createElement('canvas');
      g.width = this.cw;
      g.height = this.chh;
      const c = g.getContext('2d');
      if (bg) {
        c.fillStyle = bg;
        c.fillRect(0, 0, this.cw, this.chh);
      }
      if (ch) {
        c.font = `${Math.round(CONFIG.FONT_SIZE * this.dpr)}px ${CONFIG.FONT_STACK}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        const x = this.cw / 2, y = this.chh / 2 + this.dpr;
        if (outline) {
          c.lineJoin = 'round';
          c.strokeStyle = 'rgba(4, 6, 8, 0.95)';
          c.lineWidth = Math.max(3, Math.round(3.2 * this.dpr));
          c.strokeText(ch, x, y);
          c.strokeStyle = fg;
          c.lineWidth = Math.max(1, Math.round(1.1 * this.dpr));
          c.strokeText(ch, x, y);
        }
        c.fillStyle = fg;
        c.fillText(ch, x, y);
      }
      this.glyphs.set(k, g);
    }
    return g;
  }

  // Chunk zeminini kendi canvas'ına bir kez çizer; frame'de blitlenir.
  // Arka plan doğrudan fillRect (renkler süreklidir, önbelleğe alınmaz).
  chunkCanvas(ch) {
    if (ch.canvas) return ch.canvas;
    const size = CONFIG.CHUNK;
    const cv = document.createElement('canvas');
    cv.width = size * this.cw;
    cv.height = size * this.chh;
    const c = cv.getContext('2d');
    for (let ly = 0; ly < size; ly++) {
      for (let lx = 0; lx < size; lx++) {
        const v = tileVisual(ch.cx * size + lx, ch.cy * size + ly, ch.tiles[ly * size + lx]);
        c.fillStyle = v.bg;
        c.fillRect(lx * this.cw, ly * this.chh, this.cw, this.chh);
        if (v.ch) c.drawImage(this.glyph(v.ch, v.fg), lx * this.cw, ly * this.chh);
      }
    }
    ch.canvas = cv;
    return cv;
  }

  sx(wx) { return Math.round((wx - this.camX) * this.cw); }
  sy(wy) { return Math.round((wy - this.camY) * this.chh); }

  // --- Görüş: oyuncu hücresinden ağaç/kaya arkasına ışık geçmez ---

  updateFov(p) {
    const R = CONFIG.LIGHT.torchR;
    if (this.fov && this.fov.cx === p.x && this.fov.cy === p.y) return;
    const D = 2 * R + 1;
    const data = new Uint8Array(D * D);
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        if (dx * dx + dy * dy > R * R) continue;
        const n = Math.max(Math.abs(dx), Math.abs(dy));
        let seen = true;
        for (let s = 1; s < n; s++) {
          const tx = p.x + Math.round(dx * s / n), ty = p.y + Math.round(dy * s / n);
          if (blocksSight(tx, ty)) { seen = false; break; }
        }
        data[(dy + R) * D + (dx + R)] = seen ? 1 : 0;
      }
    }
    this.fov = { cx: p.x, cy: p.y, R, D, data };
  }

  seen(wx, wy) {
    const f = this.fov;
    if (!f) return true;
    const dx = wx - f.cx, dy = wy - f.cy;
    if (Math.abs(dx) > f.R || Math.abs(dy) > f.R) return false;
    return f.data[(dy + f.R) * f.D + (dx + f.R)] === 1;
  }

  // Hücre ışık seviyesi (0-1)
  lightAt(wx, wy, state, flicker) {
    const L = CONFIG.LIGHT;
    const p = state.player;
    let v = L.ambient;
    const dx = wx - p.px, dy = wy - p.py;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < L.torchR && p.hp > 0) {
      if (this.seen(wx, wy)) {
        const t = 1 - d / L.torchR;
        v += Math.pow(t, 1.3) * L.torch * flicker;
      } else {
        v *= L.hiddenMult;
      }
    }
    for (const n of this.litNpcs) {
      const nd = Math.hypot(wx - n.px, wy - n.py);
      if (nd < L.npcR) v += Math.pow(1 - nd / L.npcR, 1.6) * L.npc;
    }
    return v > 1 ? 1 : v;
  }

  renderLight(state, flicker) {
    const img = this.lightImg;
    const W = this.lightCanvas.width, H = this.lightCanvas.height;
    const gx0 = Math.floor(this.camX) - 1, gy0 = Math.floor(this.camY) - 1;
    const maxDark = CONFIG.LIGHT.maxDark;
    const d = img.data;
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const l = this.lightAt(gx0 + i, gy0 + j, state, flicker);
        const o = (j * W + i) * 4;
        d[o] = 4; d[o + 1] = 8; d[o + 2] = 16;   // gece mavisi gölge tonu
        d[o + 3] = Math.round((1 - l) * maxDark * 255);
      }
    }
    this.lightCtx.putImageData(img, 0, 0);
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.lightCanvas, this.sx(gx0), this.sy(gy0), W * this.cw, H * this.chh);
  }

  // --- Sprite çizimi ---

  drawSprite(ctx, sp, e, alpha, flash) {
    const flip = e.faceX < 0;
    const ax = sp.anchorX !== undefined ? sp.anchorX : Math.floor(sp.w / 2);
    const anchor = flip ? sp.w - 1 - ax : ax;
    const bx = e.px - anchor;
    const by = e.py - (sp.h - 1);

    // Ayak altı gölge: figürü zemine oturtur
    ctx.globalAlpha = 0.45 * alpha;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.ellipse(this.sx(e.px + 0.5), this.sy(e.py + 0.92), this.cw * Math.max(1, sp.w * 0.45),
      this.chh * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = alpha;
    for (let r = 0; r < sp.h; r++) {
      for (let c = 0; c < sp.w; c++) {
        let ch = sp.rows[r][c];
        if (ch === ' ') continue;
        const col = flip ? sp.w - 1 - c : c;
        if (flip && MIRROR[ch]) ch = MIRROR[ch];
        const bg = sp.bgs && sp.bgs[r][c];
        const x = this.sx(bx + col), y = this.sy(by + r);
        if (bg) {
          ctx.fillStyle = flash ? '#ffffff' : bg;
          ctx.fillRect(x, y, this.cw, this.chh);
        }
        ctx.drawImage(this.glyph(ch, flash ? '#ffffff' : sp.colors[r][c], null, true), x, y);
      }
    }
    ctx.globalAlpha = 1;
    return { top: by, cx: bx + anchor };
  }

  render(state) {
    const { ctx, canvas, cols, rows } = this;
    this.camX = state.camera.x - cols / 2;
    this.camY = state.camera.y - rows / 2;
    const time = state.time;
    const p = state.player;

    // Ekran sarsıntısı: hasar yediğinde / kritik vurduğunda kısa titreşim
    if (state.shakeT > 0) {
      const amp = state.shakeT * 1.1;
      this.camX += (Math.random() - 0.5) * amp;
      this.camY += (Math.random() - 0.5) * amp;
    }

    ctx.fillStyle = CONFIG.COLORS.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // 1) Zemin: görünür chunk canvas'ları + su ışıltısı
    const size = CONFIG.CHUNK;
    const c0 = Math.floor(this.camX / size), c1 = Math.floor((this.camX + cols) / size);
    const r0 = Math.floor(this.camY / size), r1 = Math.floor((this.camY + rows) / size);
    for (let cy = r0; cy <= r1; cy++) {
      for (let cx = c0; cx <= c1; cx++) {
        const ch = ensureChunk(cx, cy);
        ctx.drawImage(this.chunkCanvas(ch), this.sx(cx * size), this.sy(cy * size));
        ctx.globalAlpha = 0.55;
        for (let ly = 0; ly < size; ly++) {
          const wy = cy * size + ly;
          if (wy < this.camY - 1 || wy > this.camY + rows) continue;
          for (let lx = 0; lx < size; lx++) {
            const wx = cx * size + lx;
            if (wx < this.camX - 1 || wx > this.camX + cols) continue;
            if (ch.tiles[ly * size + lx] !== T.WATER) continue;
            const ph = hash2(wx, wy, 0x5E1);
            if ((time * 0.55 + ph * 7) % 6 < 1) {
              ctx.drawImage(this.glyph('~', '#cfeefa'), this.sx(wx), this.sy(wy));
            }
          }
        }
        ctx.globalAlpha = 1;
      }
    }

    // 2) Görünür figürler (y-sort)
    const vis = [];
    const margin = 4;
    const inView = (e) => e.px > this.camX - margin && e.px < this.camX + cols + margin &&
      e.py > this.camY - margin && e.py < this.camY + rows + margin;
    for (const e of state.enemies) if (e.hp > 0 && inView(e)) vis.push(e);
    this.litNpcs = [];
    for (const n of state.npcs) {
      if (n.visible && inView(n)) { vis.push(n); this.litNpcs.push(n); }
    }
    if (p.hp > 0) vis.push(p);
    vis.sort((a, b) => a.py - b.py);

    // 3) Işık: loşluk örtüsü + sıcak meşale parıltısı
    const flicker = 1 + 0.06 * Math.sin(time * 13) + 0.04 * Math.sin(time * 7.3 + 1);
    this.updateFov(p);
    this.renderLight(state, flicker);
    if (p.hp > 0) {
      const gx = this.sx(p.px + 0.5), gy = this.sy(p.py + 0.5);
      const grad = ctx.createRadialGradient(gx, gy, 0, gx, gy, CONFIG.LIGHT.torchR * this.cw * 0.9);
      grad.addColorStop(0, `rgba(255, 170, 80, ${0.16 * flicker})`);
      grad.addColorStop(1, 'rgba(255, 140, 60, 0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = 'source-over';
    }

    // 4) Figürler — ışık seviyesine göre parlaklık (karanlıkta da seçilebilir kalır)
    const marks = new Map();
    for (const e of vis) {
      const l = this.lightAt(Math.round(e.px), Math.round(e.py), state, flicker);
      const alpha = clamp(0.55 + l * 0.6, 0.6, 1);
      let sp;
      if (e.kind === 'enemy') sp = e.sprite;
      else sp = knightSprite(e === p ? KNIGHT_LOOKS.player : KNIGHT_LOOKS.npc,
        e === p ? p.attackAnimT > 0 : false);
      const flash = e === p ? p.hurtT > 0.15 : time - e.lastHitT < 0.12;
      marks.set(e, this.drawSprite(ctx, sp, e, e === p ? 1 : alpha, flash));
    }

    // Düşman durum işaretleri: sersem → turkuaz *, kovalıyor → kırmızı !
    for (const e of vis) {
      if (e.kind !== 'enemy') continue;
      const m = marks.get(e);
      if (e.stunT > 0) {
        ctx.drawImage(this.glyph('*', '#7ff0f0', null, true), this.sx(m.cx), this.sy(m.top - 1));
      } else if (e.state === 'chase' || e.state === 'attack') {
        ctx.drawImage(this.glyph('!', '#ff4a3a', null, true), this.sx(m.cx), this.sy(m.top - 1));
      }
    }

    // 5) Efektler: slash flaşları, isabet yıldızları, hasar sayıları, halkalar
    for (const fx of state.effects) {
      const k = fx.t / fx.dur;
      ctx.globalAlpha = 1 - k * 0.6;
      if (fx.type === 'slash') {
        for (const cell of fx.cells) {
          ctx.drawImage(this.glyph(fx.chars[Math.floor(k * fx.chars.length)] || '*', CONFIG.COLORS.slash, null, true),
            this.sx(cell[0]), this.sy(cell[1]));
        }
      } else if (fx.type === 'star') {
        ctx.drawImage(this.glyph('*', CONFIG.COLORS.hitStar, null, true), this.sx(fx.x), this.sy(fx.y));
      } else if (fx.type === 'dmg') {
        const rise = k * (fx.rise !== undefined ? fx.rise : 1.6);
        const text = fx.text;
        for (let i = 0; i < text.length; i++) {
          ctx.drawImage(this.glyph(text[i], fx.color, null, true),
            this.sx(fx.x + 0.5 - text.length / 2 + i), this.sy(fx.y - 1 - rise));
        }
      } else if (fx.type === 'ring') {
        const rr = Math.floor(k * 3) + 1;
        const glyphs = ['*', 'o', '.', ' '];
        for (let dx = -rr; dx <= rr; dx++) {
          for (let dy = -rr; dy <= rr; dy++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== rr) continue;
            ctx.globalAlpha = 1 - k;
            ctx.drawImage(this.glyph(glyphs[Math.min(rr, 3)], fx.color, null, true),
              this.sx(fx.x + dx), this.sy(fx.y + dy));
          }
        }
      }
    }
    ctx.globalAlpha = 1;

    // 6) Ateşböcekleri: karanlıkta parlayan küçük ışıklar
    const cxT = state.camera.x, cyT = state.camera.y;
    ctx.globalCompositeOperation = 'lighter';
    for (const f of this.fireflies) {
      const wx = cxT + f.ox + Math.sin(time * f.sp + f.ph) * f.ax;
      const wy = cyT + f.oy + Math.cos(time * f.sp * 1.3 + f.ph) * f.ay;
      const tw = 0.5 + 0.5 * Math.sin(time * 2.2 + f.ph * 3);
      const x = (wx - this.camX) * this.cw, y = (wy - this.camY) * this.chh;
      ctx.fillStyle = `rgba(255, 230, 120, ${0.10 + 0.25 * tw})`;
      ctx.beginPath();
      ctx.arc(x, y, 5 * this.dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(255, 245, 190, ${0.5 + 0.5 * tw})`;
      ctx.beginPath();
      ctx.arc(x, y, 1.4 * this.dpr, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';

    // 7) İsim etiketleri (az sayıda; fillText burada kabul edilebilir)
    ctx.font = this.labelFont;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const e of vis) {
      const m = marks.get(e);
      const top = m.top - (e.kind === 'enemy' && (e.stunT > 0 || e.state === 'chase' || e.state === 'attack') ? 1 : 0);
      if (e.kind === 'npc') {
        this.drawLabel(ctx, e.name, CONFIG.COLORS.labelNpc, m.cx, top);
      } else if (e.kind === 'enemy' && time - e.lastHitT < 3) {
        this.drawHpBar(ctx, e, m.cx, top);
        this.drawLabel(ctx, e.typeName + ' Sv' + e.level, CONFIG.COLORS.labelEnemy, m.cx, top, 7);
      }
    }
    ctx.textAlign = 'left';
  }

  drawLabel(ctx, text, color, cx, top, lift = 0) {
    const x = this.sx(cx + 0.5);
    const y = this.sy(top) - Math.round((15 + lift) * this.dpr);
    const w = Math.round(ctx.measureText(text).width);
    ctx.fillStyle = 'rgba(4, 8, 6, 0.75)';
    ctx.fillRect(x - w / 2 - 3 * this.dpr, y - this.dpr, w + 6 * this.dpr, Math.round(15 * this.dpr));
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  // Vurulan düşmanın tepesinde ince can çubuğu
  drawHpBar(ctx, e, cx, top) {
    const w = this.cw * 3, h = Math.max(3, Math.round(3 * this.dpr));
    const x = this.sx(cx + 0.5) - w / 2, y = this.sy(top) - Math.round(1 * this.dpr) - h;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    ctx.fillStyle = '#d83a2a';
    ctx.fillRect(x, y, Math.round(w * clamp(e.hp / e.maxHp, 0, 1)), h);
  }
}
