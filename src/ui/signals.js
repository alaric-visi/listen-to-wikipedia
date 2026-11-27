// The Signals settings and the on-canvas key. Both are built from
// src/data/signals.js so labels, colours and toggles stay in one place.

import { AREAS, SIGNALS } from '../data/signals.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Small static icons, matching what the renderer draws.
const ICONS = {
  reverts: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.6" opacity=".6"/>'
    + '<path d="M11.4 6.6 A3.6 3.6 0 1 0 11.2 10.2" fill="none" stroke="currentColor" stroke-width="1.4"/>'
    + '<path d="M9.4 4.9 L11.4 6.6 L13 4.6" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  risk: '<circle cx="8" cy="8" r="4" fill="rgba(255,255,255,.5)"/>'
    + '<circle cx="8" cy="8" r="6.5" fill="none" stroke="#ff6b5e" stroke-width="1.6" stroke-dasharray="2.5 2.5"/>',
  newcomers: '<circle cx="7" cy="9" r="4.5" fill="rgba(255,255,255,.5)"/>'
    + '<path d="M12.5 1.5 L13.2 3.8 L15.5 4.5 L13.2 5.2 L12.5 7.5 L11.8 5.2 L9.5 4.5 L11.8 3.8 Z" fill="#fff6c8"/>',
};

function icon(id) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[id] || '';
  return svg;
}

function areaSwatches() {
  const wrap = Object.assign(document.createElement('span'), { className: 'areas' });
  for (const a of AREAS) {
    const item = document.createElement('span');
    const dot = Object.assign(document.createElement('span'), { className: 'swatch' });
    dot.style.color = a.color;
    item.append(dot, a.label);
    wrap.append(item);
  }
  return wrap;
}

/** Checkboxes, one per signal. `onChange(id, enabled)`. */
export function buildSignalControls(container, signals, onChange) {
  container.replaceChildren();
  for (const s of SIGNALS) {
    const p = document.createElement('p');
    const box = Object.assign(document.createElement('input'), {
      type: 'checkbox', id: `signal-${s.id}`, checked: signals[s.id] !== false,
    });
    box.addEventListener('change', () => onChange(s.id, box.checked));
    const label = Object.assign(document.createElement('label'), { htmlFor: box.id });
    label.append(
      Object.assign(document.createElement('strong'), { textContent: s.label }),
      Object.assign(document.createElement('span'), { className: 'hint', textContent: ` — ${s.hint}` }),
    );
    if (s.id === 'topics') label.append(areaSwatches());
    p.append(box, ' ', label);
    container.append(p);
  }
}

/** The small key in the corner of the graphics. */
export function renderKey(container, signals) {
  container.replaceChildren();
  const row = (id, text) => {
    const p = document.createElement('p');
    if (signals[id] === false) p.className = 'off';
    if (ICONS[id]) p.append(icon(id));
    p.append(text);
    container.append(p);
  };
  const dot = (color, text, off = false) => {
    const p = document.createElement('p');
    if (off) p.className = 'off';
    const sw = Object.assign(document.createElement('span'), { className: 'swatch' });
    sw.style.color = color;
    p.append(sw, text);
    container.append(p);
  };
  dot('rgba(255,255,255,.7)', 'Registered editor');
  dot('rgb(46,204,113)', 'Logged-out editor');
  dot('rgb(155,89,182)', 'Bot');
  row('reverts', 'Revert (ring closes in)');
  row('risk', 'Likely to be reverted');
  row('newcomers', 'Newcomer');
  for (const a of AREAS) dot(a.color, `${a.label} (outline)`, signals.topics === false);
}
