// Canvas renderer. Same visual language as the original (circles sized by
// edit size, expanding rings, fading titles, new-user banner) but drawn on
// a canvas, and each circle appears exactly when its note sounds.

import { circleRadius } from '../audio/theory.js';
import { hashString, mulberry32 } from '../util/random.js';
import {
  areaInfo, areaOf, defaultSignals, isNewcomer, isRevertEdit, isRisky,
} from '../data/signals.js';

const COLORS = {
  background: '#1c2733',
  user: 'rgba(255, 255, 255, 0.5)',
  bot: 'rgba(155, 89, 182, 0.5)',
  anon: 'rgba(46, 204, 113, 0.5)',
  ring: 'rgba(255, 255, 255, 0.5)',
  banner: 'rgb(41, 128, 185)',
  text: '#fff',
  outline: 'rgb(28, 39, 51)',
  risk: '#ff6b5e',
  sparkle: '#fff6c8',
};

const LIFE_MS = 60_000;
const RING_MS = 2_500;
const LABEL_HOLD_MS = 1_000;
const LABEL_FADE_MS = 2_000;
const BANNER_MS = 7_000;
const SPARKLE_MS = 2_200;

const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export class Renderer {
  constructor(container, { onOpen = (url) => window.open(url, '_blank', 'noopener') } = {}) {
    this.container = container;
    this.onOpen = onOpen;
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('aria-label', 'Live visualisation of Wikipedia edits');
    this.canvas.setAttribute('role', 'img');
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.items = [];
    this.banners = [];
    this.hudLines = [];
    this.showTitles = true;
    this.paused = false;
    this.hover = null;
    this.signals = defaultSignals();
    this.byKey = new Map();

    this.frame = this.frame.bind(this);
    this.rafPending = false;
    this.canvas.addEventListener('mousemove', (e) => this.onMove(e));
    this.canvas.addEventListener('mouseleave', () => { this.hover = null; this.canvas.style.cursor = ''; });
    this.canvas.addEventListener('click', (e) => this.onClick(e));
    this.resize();
    this.requestFrame();
  }

  requestFrame() {
    if (this.rafPending || this.paused) return;
    this.rafPending = true;
    requestAnimationFrame(this.frame);
  }

  /** Call after the container changes size. */
  resize() {
    const rect = this.container.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** Stable position for an article, so repeat edits land in the same place. */
  positionFor(edit) {
    const r = circleRadius(edit.changeSize ?? 0);
    const rand = mulberry32(hashString(`${edit.langCode}:${edit.title}`));
    return {
      x: rand() * (this.width - r) + r,
      y: rand() * (this.height - r) + r,
      r,
    };
  }

  /** Horizontal position as a stereo pan value in [-1, 1]. */
  panFor(edit) {
    const { x } = this.positionFor(edit);
    return (x / this.width) * 2 - 1;
  }

  /**
   * @param {object} edit
   * @param {object} opts
   * @param {number} [opts.at]     performance.now() time to appear
   * @param {boolean} [opts.silent] faint circle, no title (filtered out by tags)
   */
  addEdit(edit, { at = performance.now(), silent = false, lead = 0 } = {}) {
    if (this.paused) return; // background listening: nothing to draw
    // Frames don't run in hidden tabs, so prune here too.
    if (this.items.length > 3000) this.prune(performance.now());
    const { x, y, r } = this.positionFor(edit);
    const type = edit.isAnon ? 'anon' : edit.isBot ? 'bot' : 'user';
    const item = {
      x, y, r, type, born: at, silent,
      startOpacity: silent ? 0.2 : 1,
      label: edit.title,
      url: edit.url,
      labelUntil: !silent && this.showTitles ? at + LABEL_HOLD_MS + LABEL_FADE_MS : 0,
      labelFrom: at,
      sparkSeed: hashString(edit.key || edit.title || '') % 360,
      lead, // ms before `born` during which a revert's ring closes in
    };
    this.applySignals(item, edit);
    this.items.push(item);
    if (edit.key) this.byKey.set(edit.key, item);
  }

  /** Late enrichment (revert, risk, topics) for an edit already on screen. */
  updateEdit(edit, patch = {}) {
    const item = edit && this.byKey.get(edit.key);
    if (!item) return false;
    this.applySignals(item, { ...edit, ...patch });
    return true;
  }

  applySignals(item, edit) {
    item.revert = isRevertEdit(edit);
    item.risky = isRisky(edit);
    item.newcomer = isNewcomer(edit);
    const area = areaInfo(areaOf(edit));
    item.area = area ? area.id : null;
    item.areaColor = area ? area.color : null;
  }

  setSignals(changes) {
    this.signals = { ...this.signals, ...changes };
  }

  addNewUser(edit, message, { at = performance.now() } = {}) {
    if (this.paused) return;
    this.banners.push({ born: at, message, url: edit.userTalkUrl });
  }

  /** Status lines drawn bottom-left (edits per minute, active tags). */
  setHud(lines) {
    this.hudLines = lines;
  }

  setPaused(paused) {
    this.paused = paused;
    this.canvas.hidden = paused;
    if (paused) {
      this.items = [];
      this.banners = [];
    } else {
      this.resize();
      this.requestFrame();
    }
  }

  prune(now) {
    this.items = this.items.filter((it) => now - it.born < LIFE_MS);
    if (this.byKey.size > this.items.length + 200) {
      const live = new Set(this.items);
      for (const [k, it] of this.byKey) if (!live.has(it)) this.byKey.delete(k);
    }
    this.banners = this.banners.filter((b) => now - b.born < BANNER_MS);
  }

  frame() {
    this.rafPending = false;
    if (this.paused) return;
    const now = performance.now();
    this.prune(now);
    this.draw(now);
    this.requestFrame();
  }

  draw(now) {
    const ctx = this.ctx;
    ctx.fillStyle = COLORS.background;
    ctx.fillRect(0, 0, this.width, this.height);

    const labels = [];
    for (const it of this.items) {
      const age = now - it.born;
      if (age < 0) {
        // A revert's backwards note is already swelling: close the ring in.
        if (it.lead && -age <= it.lead && this.signals.reverts && it.revert) {
          const k = 1 - -age / it.lead;
          ctx.globalAlpha = it.startOpacity * (0.15 + 0.6 * k);
          ctx.strokeStyle = (this.signals.topics && it.areaColor) || COLORS.ring;
          ctx.lineWidth = 2 + 3 * k;
          ctx.beginPath();
          ctx.arc(it.x, it.y, it.r + 2 + 46 * (1 - k), 0, Math.PI * 2);
          ctx.stroke();
        }
        continue; // the circle appears when its note sounds
      }
      const life = 1 - easeInOutCubic(Math.min(1, age / LIFE_MS));
      const opacity = it.startOpacity * life;

      const sig = this.signals;
      const tint = sig.topics && it.areaColor;
      if (age < RING_MS) {
        const t = Math.sqrt(age / RING_MS);
        ctx.globalAlpha = it.startOpacity * (1 - t) * (tint ? 0.8 : 1);
        ctx.fillStyle = tint ? it.areaColor : COLORS.ring;
        ctx.beginPath();
        if (sig.reverts && it.revert) {
          // Reverts: the ring that closed in fades where it landed.
          const k = age / RING_MS;
          ctx.globalAlpha = it.startOpacity * (1 - k) * 0.8;
          ctx.strokeStyle = tint ? it.areaColor : COLORS.ring;
          ctx.lineWidth = 5 * (1 - k) + 1;
          ctx.arc(it.x, it.y, it.r + 2, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.arc(it.x, it.y, it.r + 20 + 20 * t, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.globalAlpha = opacity;
      ctx.fillStyle = COLORS[it.type];
      ctx.beginPath();
      ctx.arc(it.x, it.y, it.r, 0, Math.PI * 2);
      ctx.fill();

      if (tint && !it.silent) {
        ctx.globalAlpha = opacity * 0.9;
        ctx.strokeStyle = it.areaColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(it.x, it.y, Math.max(1, it.r - 1), 0, Math.PI * 2);
        ctx.stroke();
      }
      if (sig.risk && it.risky && !it.silent) {
        ctx.globalAlpha = opacity;
        ctx.strokeStyle = COLORS.risk;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(it.x, it.y, it.r + 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (sig.reverts && it.revert && !it.silent) {
        // A small backwards arrow at the centre.
        this.drawRevertMark(it, opacity);
      }
      if (sig.newcomers && it.newcomer && !it.silent) this.drawSparkle(it, age, opacity);

      if (it.labelUntil > now && it.label) {
        const shown = now - it.labelFrom;
        const a = shown < LABEL_HOLD_MS ? 1 : Math.max(0, 1 - (shown - LABEL_HOLD_MS) / LABEL_FADE_MS);
        labels.push({ it, a });
      }
    }

    ctx.font = '16px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    for (const { it, a } of labels) {
      ctx.globalAlpha = a;
      ctx.strokeStyle = COLORS.outline;
      ctx.strokeText(it.label, it.x, it.y);
      ctx.fillStyle = COLORS.text;
      ctx.fillText(it.label, it.x, it.y);
    }

    for (const b of this.banners) this.drawBanner(b, now - b.born);
    this.drawHud();
    ctx.globalAlpha = 1;
  }

  drawRevertMark(it, opacity) {
    const ctx = this.ctx;
    const s = Math.max(4, Math.min(9, it.r * 0.5));
    ctx.globalAlpha = opacity * 0.9;
    ctx.strokeStyle = COLORS.text;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(it.x, it.y, s, -Math.PI * 0.15, Math.PI * 1.2);
    ctx.stroke();
    // Arrow head at the end of the arc, pointing anticlockwise.
    const a = -Math.PI * 0.15;
    const hx = it.x + s * Math.cos(a);
    const hy = it.y + s * Math.sin(a);
    ctx.beginPath();
    ctx.moveTo(hx - 3, hy - 3);
    ctx.lineTo(hx, hy);
    ctx.lineTo(hx + 3.5, hy - 2);
    ctx.stroke();
  }

  drawSparkle(it, age, opacity) {
    const ctx = this.ctx;
    ctx.fillStyle = COLORS.sparkle;
    const base = (it.sparkSeed * Math.PI) / 180;
    if (age < SPARKLE_MS) {
      // Three glints that drift outwards and fade.
      const k = age / SPARKLE_MS;
      for (let i = 0; i < 3; i++) {
        const ang = base + (i * Math.PI * 2) / 3 + k * 1.2;
        const d = it.r + 6 + 18 * k;
        ctx.globalAlpha = (1 - k) * it.startOpacity;
        this.star(it.x + d * Math.cos(ang), it.y + d * Math.sin(ang), 3.5 * (1 - k * 0.5));
      }
    }
    // A lasting small star on the rim.
    ctx.globalAlpha = opacity * 0.85;
    this.star(it.x + (it.r + 3) * Math.cos(base), it.y + (it.r + 3) * Math.sin(base), 2.5);
  }

  star(x, y, s) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x, y - s * 1.6);
    ctx.lineTo(x + s * 0.4, y - s * 0.4);
    ctx.lineTo(x + s * 1.6, y);
    ctx.lineTo(x + s * 0.4, y + s * 0.4);
    ctx.lineTo(x, y + s * 1.6);
    ctx.lineTo(x - s * 0.4, y + s * 0.4);
    ctx.lineTo(x - s * 1.6, y);
    ctx.lineTo(x - s * 0.4, y - s * 0.4);
    ctx.closePath();
    ctx.fill();
  }

  drawBanner(b, age) {
    if (age < 0) return;
    const ctx = this.ctx;
    // Fade in over 3 s, hold, fade out from 4 s to 7 s (as the original).
    const fadeIn = Math.min(1, Math.max(0, (age - 100) / 3000));
    const fadeOut = age < 4000 ? 1 : Math.max(0, 1 - (age - 4000) / 3000);
    ctx.globalAlpha = fadeIn * fadeOut;
    ctx.fillStyle = COLORS.banner;
    ctx.fillRect(0, 0, this.width, 35);
    if (age > 1500) {
      ctx.globalAlpha = Math.min(1, (age - 1500) / 1000) * fadeOut;
      ctx.fillStyle = COLORS.text;
      ctx.font = '16px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.message, this.width / 2, 18);
    }
  }

  drawHud() {
    const ctx = this.ctx;
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    this.hudLines.forEach((text, i) => {
      const y = this.height - 25 * (this.hudLines.length - i);
      const w = Math.max(135, ctx.measureText(text).width + 10);
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = COLORS.banner;
      ctx.fillRect(0, y, w, 25);
      ctx.globalAlpha = 1;
      ctx.fillStyle = COLORS.text;
      ctx.fillText(text, 5, y + 13);
    });
  }

  hitTest(x, y) {
    const now = performance.now();
    for (const b of this.banners) {
      const age = now - b.born;
      if (age >= 0 && age < BANNER_MS && y <= 35) return { banner: b };
    }
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (now < it.born) continue;
      const dx = x - it.x;
      const dy = y - it.y;
      if (dx * dx + dy * dy <= Math.max(it.r, 6) ** 2) return { item: it };
    }
    return null;
  }

  pointer(e) {
    const rect = this.canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  onMove(e) {
    const hit = this.hitTest(...this.pointer(e));
    this.canvas.style.cursor = hit ? 'pointer' : '';
    const it = hit?.item;
    if (it && it !== this.hover) {
      const now = performance.now();
      if (it.labelUntil < now) {
        // Hovering re-shows the title, as in the original.
        it.labelFrom = now;
        it.labelUntil = now + LABEL_HOLD_MS + LABEL_FADE_MS;
      }
    }
    this.hover = it || null;
  }

  onClick(e) {
    const hit = this.hitTest(...this.pointer(e));
    if (hit?.banner) this.onOpen(hit.banner.url);
    else if (hit?.item?.url) this.onOpen(hit.item.url);
  }
}
