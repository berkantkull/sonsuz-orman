// ui.js — DOM'un tek sahibi: HUD, barlar, sohbet paneli, portre, minimap,
// başlangıç ve ölüm ekranları. Canvas'a yalnızca portre/minimap için dokunur.
// Performans kuralı: DOM'a yalnızca değer değiştiğinde yazılır.

import { CONFIG } from './config.js';
import { PORTRAIT, START_LOGO, DEATH_LOGO } from './sprites.js';
import { ensureChunk } from './world.js';
import { ENEMY_SPRITES, ENEMY_TYPES } from './enemy.js';

const $ = (id) => document.getElementById(id);

export class UI {
  constructor() {
    this.el = {
      name: $('stat-name'), level: $('stat-level'),
      hpFill: $('hp-fill'), hpText: $('hp-text'),
      xpFill: $('xp-fill'), xpText: $('xp-text'),
      kills: $('stat-kills'), deaths: $('stat-deaths'),
      chat: $('chat-lines'),
      online: $('online-count'),
      btnSound: $('btn-sound'),
      start: $('overlay-start'), nameInput: $('name-input'), btnStart: $('btn-start'),
      startLogo: $('start-logo'), startHint: $('start-hint'),
      death: $('overlay-death'), deathLogo: $('death-logo'), deathInfo: $('death-info'),
      btnRespawn: $('btn-respawn'), resetSave: $('reset-save'),
      debug: $('debug'),
      skills: Array.from(document.querySelectorAll('.skill')),
      questName: $('quest-name'), questProg: $('quest-progress'),
      guide: $('overlay-guide'), btnGuideClose: $('btn-guide-close'), btnGuide: $('btn-guide'),
    };
    this.cache = {};
    this.lastFrameKey = '';
    this.lastMinimap = 0;
    this.deathTimer = null;

    this.el.startLogo.textContent = START_LOGO.join('\n');
    this.el.deathLogo.textContent = DEATH_LOGO.join('\n');
    this.initPortrait();
    this.fillGuideEnemies();

    // Yetenek çubuğu etiketleri config'ten
    this.el.skills.forEach((el, i) => {
      const def = CONFIG.SKILLS[i];
      if (!def) return;
      el.querySelector('.skill-name').textContent = def.name;
      el.querySelector('.skill-key').textContent = def.key;
      el.title = `${def.name} — ${def.desc} (${def.unlockLvl}. seviyede açılır)`;
    });
  }

  // Rehberdeki düşler listesine sprite'ları doldur
  fillGuideEnemies() {
    const notes = {
      goblin: 'Hızlı ve sinirli ama gevişik. Yeni şövalyelerin ilk sınavı.',
      wolf: 'Sürüyle gezer, çok hızlı koşar. Kalkan darbesiyle durdur.',
      slime: 'Yavaş ama dayanıklı; vurduğunda az hasar verir, ısrarcıdır.',
      troll: 'DERİN ORMAN (band 3+). Ağır vurur, çok canı var. Tek başına girme.',
    };
    document.querySelectorAll('.enemy-row').forEach((row) => {
      const type = row.dataset.type;
      const sp = ENEMY_SPRITES[type];
      const pre = row.querySelector('pre');
      if (sp && pre) pre.textContent = sp.rows.join('\n');
      const note = row.querySelector('.enemy-note');
      if (note && notes[type]) note.textContent = notes[type];
      const name = row.querySelector('.enemy-name');
      if (name && ENEMY_TYPES[type]) name.textContent = ENEMY_TYPES[type].name;
    });
  }

  async ready() { await document.fonts.ready; }

  // --- Portre ---

  initPortrait() {
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = `${CONFIG.PORTRAIT_FONT_SIZE}px ${CONFIG.FONT_STACK}`;
    this.pCellW = Math.ceil(probe.measureText('M').width);
    this.pCellH = Math.ceil(CONFIG.PORTRAIT_FONT_SIZE * 1.3);
    this.pDpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const id of ['portrait', 'start-portrait']) {
      const cv = $(id);
      if (!cv) continue;
      cv.style.width = PORTRAIT.width * this.pCellW + 'px';
      cv.style.height = PORTRAIT.height * this.pCellH + 'px';
      cv.width = Math.round(PORTRAIT.width * this.pCellW * this.pDpr);
      cv.height = Math.round(PORTRAIT.height * this.pCellH * this.pDpr);
      if (id === 'portrait') this.pctx = cv.getContext('2d');
      else this.sctx = cv.getContext('2d');
    }
    this.lastFrameKey = '';
    this.lastStartKey = '';
  }

  // Ortak portre boyaması: orman havasında zemin + karakter
  paintPortrait(ctx, frame) {
    const W = PORTRAIT.width, H = PORTRAIT.height;
    const cw = this.pCellW * this.pDpr, chh = this.pCellH * this.pDpr;
    // Zemin: yukarıdan aşağı koyulaşan orman havası
    const grad = ctx.createLinearGradient(0, 0, 0, H * chh);
    grad.addColorStop(0, '#0b1710');
    grad.addColorStop(0.72, '#0a130c');
    grad.addColorStop(1, '#08100a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W * cw, H * chh);
    ctx.font = `${Math.round(CONFIG.PORTRAIT_FONT_SIZE * this.pDpr)}px ${CONFIG.FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const ch = frame.rows[r][c];
        if (ch === ' ') continue;
        ctx.fillStyle = frame.colors[r][c] || '#c9d2da';
        ctx.fillText(ch, (c + 0.5) * cw, (r + 0.5) * chh);
      }
    }
  }

  drawPortrait(state) {
    const p = state.player;
    let anim, idx;
    if (p.attackAnimT > 0) {
      anim = 'attack';
      idx = Math.min(2, Math.floor((0.28 - p.attackAnimT) / 0.08));
    } else if (p.moveT < 1) {
      anim = 'walk';
      idx = Math.floor(state.time * 1000 / PORTRAIT.timings.walk) % 2;
    } else {
      anim = 'idle';
      idx = Math.floor(state.time * 1000 / PORTRAIT.timings.idle) % 2;
    }
    const key = anim + idx;
    if (key === this.lastFrameKey) return;
    this.lastFrameKey = key;
    this.paintPortrait(this.pctx, PORTRAIT.frames[anim][idx]);
  }

  // Başlangıç ekranı: sakin nefes alan şövalye
  drawStartPortrait() {
    if (!this.sctx) return;
    const t = performance.now() / 1000;
    const idx = Math.floor(t * 1000 / PORTRAIT.timings.idle) % 2;
    const key = 'i' + idx;
    if (key === this.lastStartKey) return;
    this.lastStartKey = key;
    this.paintPortrait(this.sctx, PORTRAIT.frames.idle[idx]);
  }

  // --- HUD ---

  set(el, text, key) {
    if (this.cache[key] === text) return;
    this.cache[key] = text;
    el.textContent = text;
  }

  updateHUD(state) {
    const p = state.player;
    if (!p) return;

    this.set(this.el.name, p.name, 'name');
    this.set(this.el.level, 'Sv ' + p.level, 'level');
    this.set(this.el.hpText, `${p.hp}/${p.maxHp}`, 'hpText');
    this.set(this.el.xpText, `${p.xp}/${p.xpNext}`, 'xpText');
    this.set(this.el.kills, 'Kesim: ' + p.kills, 'kills');
    this.set(this.el.deaths, 'Ölüm: ' + p.deaths, 'deaths');

    const hpPct = Math.max(0, Math.round(p.hp / p.maxHp * 100));
    if (this.cache.hpPct !== hpPct) {
      this.cache.hpPct = hpPct;
      this.el.hpFill.style.width = hpPct + '%';
      this.el.hpFill.classList.toggle('low', hpPct <= 25);
    }
    const xpPct = Math.max(0, Math.min(100, Math.round(p.xp / p.xpNext * 100)));
    if (this.cache.xpPct !== xpPct) {
      this.cache.xpPct = xpPct;
      this.el.xpFill.style.width = xpPct + '%';
    }
  }

  setOnlineCount(n) {
    this.set(this.el.online, `Çevrimiçi: ${n}`, 'online');
  }

  // --- Yetenek çubuğu & görev kutusu ---

  updateSkills(state) {
    const p = state.player;
    if (!p) return;
    this.el.skills.forEach((el, i) => {
      const def = CONFIG.SKILLS[i];
      if (!def) return;
      const locked = p.level < def.unlockLvl;
      const cdFrac = p.skillCd[i] / def.cd;
      el.classList.toggle('locked', locked);
      el.classList.toggle('cooling', cdFrac > 0);
      el.classList.toggle('active', i === 2 && p.buffT > 0);
      const fill = el.querySelector('.skill-cd');
      const h = Math.round(cdFrac * 100);
      if (fill.dataset.h !== String(h)) {
        fill.dataset.h = String(h);
        fill.style.height = h + '%';
      }
      const lock = el.querySelector('.skill-lock');
      if (lock) lock.textContent = locked ? 'Sv ' + def.unlockLvl : '';
    });
  }

  setQuest(info) {
    this.set(this.el.questName, info.name, 'questName');
    this.set(this.el.questProg, `${info.desc} — ${info.prog}`, 'questProg');
  }

  // --- Rehber ---

  bindGuide(onToggle, onClose) {
    this.el.btnGuideClose.addEventListener('click', () => { this.el.btnGuideClose.blur(); onClose(); });
    this.el.btnGuide.addEventListener('click', () => { this.el.btnGuide.blur(); onToggle(); });
    document.querySelectorAll('.open-guide').forEach((a) => {
      a.addEventListener('click', (e) => { e.preventDefault(); onToggle(); });
    });
  }

  showGuide(open) {
    this.el.guide.classList.toggle('hidden', !open);
  }

  // --- Sohbet ---

  addChat(msg) {
    const box = this.el.chat;
    const line = document.createElement('div');
    line.className = 'chat-line ' + (msg.kind || 'npc');

    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;

    const t = document.createElement('span');
    t.className = 'chat-time';
    const mins = Math.floor(stateTime / 60), secs = Math.floor(stateTime % 60);
    t.textContent = `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}] `;
    line.appendChild(t);

    if (msg.from) {
      const who = document.createElement('span');
      who.className = 'chat-from';
      who.textContent = msg.from + ': ';
      line.appendChild(who);
    }
    const tx = document.createElement('span');
    tx.textContent = msg.text;
    line.appendChild(tx);

    box.appendChild(line);
    while (box.children.length > CONFIG.CHAT.maxLines) box.removeChild(box.firstChild);
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }

  // --- Ekranlar ---

  showStart(prefill, onStart) {
    this.el.start.classList.remove('hidden');
    this.el.nameInput.value = prefill || '';
    this.el.btnStart.addEventListener('click', () => {
      const name = (this.el.nameInput.value || '').trim() || 'Şövalye';
      this.el.btnStart.blur();
      onStart(name);
    });
    this.el.nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const name = (this.el.nameInput.value || '').trim() || 'Şövalye';
        onStart(name);
      }
    });
    setTimeout(() => this.el.nameInput.focus(), 50);
  }

  hideStart() {
    this.el.start.classList.add('hidden');
  }

  showDeath(byName) {
    this.el.death.classList.remove('hidden');
    this.el.deathInfo.textContent = `Bir ${byName} seni alt etti. Orman bekliyor...`;
    let remain = 3;
    const btn = this.el.btnRespawn;
    const upd = () => {
      btn.textContent = remain > 0 ? `YENİDEN DOĞ (${remain})` : 'YENİDEN DOĞ (SPACE)';
    };
    upd();
    clearInterval(this.deathTimer);
    this.deathTimer = setInterval(() => { remain--; upd(); if (remain <= 0) clearInterval(this.deathTimer); }, 1000);
  }

  hideDeath() {
    clearInterval(this.deathTimer);
    this.el.death.classList.add('hidden');
  }

  bindRespawn(fn) {
    this.el.btnRespawn.addEventListener('click', () => { this.el.btnRespawn.blur(); fn(); });
    this.el.resetSave.addEventListener('click', (e) => {
      e.preventDefault();
      if (confirm('Kayıt silinsin mi? (Seviye ve istatistikler gider)')) {
        localStorage.removeItem(CONFIG.SAVE_KEY);
        location.reload();
      }
    });
  }

  bindSound(fn, initialMuted) {
    this.setSoundLabel(initialMuted);
    this.el.btnSound.addEventListener('click', () => { this.el.btnSound.blur(); fn(); });
  }

  setSoundLabel(muted) {
    this.el.btnSound.textContent = muted ? '♪ ses: kapalı' : '♪ ses: açık';
  }

  setDebug(visible, html) {
    this.el.debug.classList.toggle('hidden', !visible);
    if (visible && html !== undefined) this.el.debug.innerHTML = html;
  }

  // --- Minimap ---

  updateMinimap(state, renderer, now) {
    if (now - this.lastMinimap < 0.5) return;
    this.lastMinimap = now;
    const cv = document.getElementById('minimap');
    const ctx = cv.getContext('2d');
    const size = 160;   // tile kapsama (5x5 chunk)
    const dpr = renderer.dpr;
    if (cv.width !== Math.round(150 * dpr)) {
      cv.width = Math.round(150 * dpr);
      cv.height = Math.round(150 * dpr);
    }
    const px = cv.width / size;   // hücre başına piksel
    ctx.fillStyle = '#060a06';
    ctx.fillRect(0, 0, cv.width, cv.height);

    const p = state.player;
    const half = size / 2;
    const CH = CONFIG.CHUNK;
    const pcx = Math.floor(p.px / CH), pcy = Math.floor(p.py / CH);
    ctx.imageSmoothingEnabled = false;
    for (let cy = pcy - 3; cy <= pcy + 3; cy++) {
      for (let cx = pcx - 3; cx <= pcx + 3; cx++) {
        const dx = (cx * CH - p.px + half) * px;
        const dy = (cy * CH - p.py + half) * px;
        if (dx > cv.width || dy > cv.height || dx + CH * px < 0 || dy + CH * px < 0) continue;
        ctx.drawImage(this.miniChunk(ensureChunk(cx, cy)), dx, dy, CH * px, CH * px);
      }
    }
    const dot = (x, y, color, s) => {
      const mx = (x - p.px + half) * px, my = (y - p.py + half) * px;
      if (mx < 0 || my < 0 || mx > cv.width || my > cv.height) return;
      ctx.fillStyle = color;
      ctx.fillRect(mx - s / 2, my - s / 2, s, s);
    };
    for (const e of state.enemies) {
      if (e.hp > 0) dot(e.px, e.py, e.elite ? '#ff6347' : '#e04a3a', 3 * dpr);
    }
    for (const n of state.npcs) {
      if (n.visible) dot(n.px, n.py, '#4ee6e6', 3 * dpr);
    }
    dot(p.px, p.py, '#000', 7 * dpr);
    dot(p.px, p.py, '#ffd75e', 5 * dpr);
  }

  // Mini harita için parça başına hücre=1 piksel görüntü; renkler haritadakinden
  // daha parlak (küçük boyutta koyu tonlar seçilemiyor).
  miniChunk(ch) {
    if (ch.mini) return ch.mini;
    const CH = CONFIG.CHUNK;
    const cv = document.createElement('canvas');
    cv.width = CH;
    cv.height = CH;
    const c = cv.getContext('2d');
    const colors = ['#2f5a26', '#3e7032', '#1f6a2a', '#2f6fa0', '#8a9096', '#7a6040'];
    for (let y = 0; y < CH; y++) {
      for (let x = 0; x < CH; x++) {
        c.fillStyle = colors[ch.tiles[y * CH + x]];
        c.fillRect(x, y, 1, 1);
      }
    }
    ch.mini = cv;
    return cv;
  }
}

// Sohbet zaman damgası main'den beslenir (oyun süresi)
let stateTime = 0;
export function setUiTime(t) { stateTime = t; }
