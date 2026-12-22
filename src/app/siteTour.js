// @ts-check
/**
 * Движок интерактивного тура по интерфейсу сайта (с «прожектором»: затемняем фон вокруг цели
 * четырьмя прямоугольниками, рисуем акцентную рамку и показываем карточку шага внутри окна).
 *
 * Важно:
 * - Не используем role="dialog" у карточки тура: это role="region", чтобы её не путали с модальными окнами
 *   (и Esc на ней управлялся отдельно, а не требовал inert на всём приложении).
 * - Кнопки тура используют data-tour-act (а не data-action игры) и свои обработчики.
 * - Модуль ни от кого не импортирует main.js и не обращается к document на верхнем уровне.
 */

let activeState = null;

function findFirstVisible(selectors) {
  if (typeof document === 'undefined' || !selectors || !selectors.length) return null;
  for (const sel of selectors) {
    try {
      const list = document.querySelectorAll(sel);
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (!(el instanceof HTMLElement)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        const cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        return el;
      }
    } catch (_e) { /* некорректный селектор пропускаем */ }
  }
  return null;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function setRectStyle(el, x, y, w, h) {
  if (!el) return;
  el.style.left = Math.round(x) + 'px';
  el.style.top = Math.round(y) + 'px';
  el.style.width = Math.max(0, Math.round(w)) + 'px';
  el.style.height = Math.max(0, Math.round(h)) + 'px';
}

function getStickyHeaderBottom() {
  if (typeof document === 'undefined') return 0;
  const cands = document.querySelectorAll('.app-topbar .topbar-inner, .app-topbar, .start-topbar');
  for (let i = 0; i < cands.length; i++) {
    const r = cands[i].getBoundingClientRect();
    const pos = window.getComputedStyle(cands[i]).position;
    if ((pos === 'sticky' || pos === 'fixed') && r.top <= 4 && r.height > 20 && r.height < window.innerHeight * 0.5) {
      return Math.min(140, r.bottom);
    }
  }
  return 0;
}

export function isSiteTourActive() {
  return Boolean(activeState && activeState.active);
}

export function getSiteTourStepInfo() {
  if (!activeState || !activeState.active) return null;
  return { kind: activeState.opts.kind || 'site', index: activeState.index, total: activeState.steps.length };
}

/** Отрисовать текущую геометрию шага без смены экрана и без прокрутки. */
function paintGeometry(st) {
  if (!st || !st.active || typeof document === 'undefined') return;
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;
  const step = st.steps[st.index];
  const target = findFirstVisible(st.currentTargets || (step && step.targets) || []);

  let hole = null;
  if (target && st.highlightTarget !== false) {
    const r = target.getBoundingClientRect();
    const isHeaderEl = Boolean(target.closest && target.closest('.app-topbar, .start-topbar'));
    const hb = isHeaderEl ? 0 : getStickyHeaderBottom();
    const top = isHeaderEl ? Math.max(4, Math.round(r.top) - 2) : Math.max(Math.round(r.top), hb ? hb : 8);
    const bottom = isHeaderEl ? Math.min(vh - 4, Math.round(r.bottom) + 4) : Math.min(Math.round(r.bottom), vh - 6);
    if (bottom - top > 8 && r.width > 8) {
      const left = clamp(r.left - 6, 6, Math.max(6, vw - 20));
      const right = clamp(r.right + 6, left + 12, vw - 6);
      hole = { left, top, right, bottom };
    }
  }

  if (hole) {
    setRectStyle(st.shades.top, 0, 0, vw, hole.top);
    setRectStyle(st.shades.bottom, 0, hole.bottom, vw, Math.max(0, vh - hole.bottom));
    setRectStyle(st.shades.left, 0, hole.top, hole.left, Math.max(0, hole.bottom - hole.top));
    setRectStyle(st.shades.right, hole.right, hole.top, Math.max(0, vw - hole.right), Math.max(0, hole.bottom - hole.top));
    st.ring.style.display = 'block';
    setRectStyle(st.ring, hole.left, hole.top, hole.right - hole.left, hole.bottom - hole.top);
    st.layer.classList.add('has-spotlight');
  } else {
    setRectStyle(st.shades.top, 0, 0, vw, vh);
    st.shades.left.style.width = '0px';
    st.shades.left.style.height = '0px';
    st.shades.right.style.width = '0px';
    st.shades.right.style.height = '0px';
    st.shades.bottom.style.width = '0px';
    st.shades.bottom.style.height = '0px';
    st.ring.style.display = 'none';
    st.layer.classList.remove('has-spotlight');
  }

  // Карточка тура — всегда полностью в пределах экрана:
  const margin = 12;
  const cardW = Math.max(240, Math.min(432, vw - 24));
  st.card.style.width = Math.round(cardW) + 'px';
  st.card.style.left = '0px';
  st.card.style.top = '0px';
  const cardH = Math.min(vh - 20, st.card.getBoundingClientRect().height || 240);
  const maxX = Math.max(margin, vw - cardW - margin);
  const maxY = Math.max(margin, vh - cardH - margin);

  let chosen = null;
  const candidates = [];
  if (hole) {
    candidates.push({ x: hole.left, y: hole.bottom + 16, zone: 'below' });
    candidates.push({ x: hole.left, y: hole.top - cardH - 16, zone: 'above' });
    candidates.push({ x: hole.right + 16, y: hole.top, zone: 'right' });
    candidates.push({ x: hole.left - cardW - 16, y: hole.top, zone: 'left' });
  }
  const fits = (x, y) => {
    const cx = clamp(x, margin, maxX);
    const cy = clamp(y, margin, maxY);
    const fitsRaw = x >= margin - 1 && y >= margin - 1 && x + cardW <= vw - margin + 1 && y + cardH <= vh - margin + 1;
    if (!fitsRaw) return null;
    if (hole) {
      const overlapX = Math.min(cx + cardW, hole.right) - Math.max(cx, hole.left);
      const overlapY = Math.min(cy + cardH, hole.bottom) - Math.max(cy, hole.top);
      if (overlapX > 4 && overlapY > 4) return null;
    }
    return { x: cx, y: cy };
  };

  for (const c of candidates) {
    const ok = fits(c.x, c.y);
    if (ok) { chosen = ok; break; }
  }
  if (!chosen) {
    chosen = {
      x: clamp(hole ? (hole.left + (hole.right - hole.left) / 2 - cardW / 2) : (vw - cardW) / 2, margin, maxX),
      y: clamp(hole && hole.bottom < vh * 0.5 ? hole.bottom + 16 : Math.max(margin, vh - cardH - margin - 8), margin, maxY),
    };
  }

  st.card.style.left = Math.round(chosen.x) + 'px';
  st.card.style.top = Math.round(chosen.y) + 'px';
}

export function syncSiteTour() {
  if (!activeState || !activeState.active) return;
  paintGeometry(activeState);
}

function showStep(st, index) {
  if (!st || !st.active) return;
  st.index = clamp(index, 0, st.steps.length - 1);
  const step = st.steps[st.index];
  st.currentTargets = Array.isArray(step.targets) ? step.targets.slice() : [];
  st.highlightTarget = st.currentTargets.length > 0;

  const n = st.steps.length;
  const last = st.index === n - 1;
  st.counterEl.textContent = `Шаг ${st.index + 1} из ${n}`;
  st.titleEl.textContent = step.title || 'Шаг тура';
  st.textEl.textContent = step.text || '';
  st.barEl.style.width = Math.round(((st.index + 1) / Math.max(1, n)) * 100) + '%';

  st.prevBtn.disabled = st.index === 0;
  st.prevBtn.setAttribute('aria-disabled', st.index === 0 ? 'true' : 'false');
  st.nextBtn.style.display = last ? 'none' : '';
  st.finishBtn.style.display = last ? '' : 'none';

  // Переход между экранами, если шаг подсвечивает блок конкретного экрана (логика в main.js, синхронно):
  if (typeof st.opts.onPrepareStep === 'function') {
    try { st.opts.onPrepareStep(step, st.index); } catch (err) { console.error('Tour prepare step error', err); }
  }
  if (!st.active) return;

  // Прокручиваем цель шага в комфортную зону (мгновенно, чтобы прожектор сразу лёг точно):
  if (st.highlightTarget) {
    const target = findFirstVisible(st.currentTargets);
    if (target) {
      const r = target.getBoundingClientRect();
      const vh = window.innerHeight || 800;
      const hb = getStickyHeaderBottom();
      const desiredTop = r.height > vh * 0.55
        ? (hb + 16)
        : clamp(Math.round((vh - Math.min(r.height, vh * 0.6)) / 2), hb + 16, Math.max(hb + 16, vh - r.height - 16));
      const isHeaderTarget = Boolean(target.closest && target.closest('.app-topbar, .start-topbar'));
      if (!isHeaderTarget && (r.top < hb + 8 || r.bottom > vh - 16 || Math.abs(r.top - desiredTop) > 90)) {
        const targetY = Math.max(0, Math.round(window.scrollY + r.top - desiredTop));
        try { window.scrollTo(0, targetY); } catch (_e) { /* noop */ }
      }
    }
  }

  paintGeometry(st);
  try { st.titleEl.focus({ preventScroll: true }); } catch (_e) { /* noop */ }

  // Несколько кадров подряд выравниваем рамку (после перерисовки блоков / загрузки шрифтов):
  st.measureUntil = Date.now() + 380;
  const tick = () => {
    if (!st.active) return;
    paintGeometry(st);
    if (Date.now() < st.measureUntil) {
      st.rafId = window.requestAnimationFrame(tick);
    }
  };
  st.rafId = window.requestAnimationFrame(tick);
}

/** Запуск тура. opts: { steps, kind, onPrepareStep(step, idx), onEnd(reason) } */
export function startSiteTour(opts) {
  if (typeof document === 'undefined' || !Array.isArray(opts.steps) || !opts.steps.length) return false;
  if (activeState) stopSiteTour('restart');

  const root = document.getElementById('tour-root') || document.body;

  const layer = document.createElement('div');
  layer.className = 'ff-tour-layer';
  layer.setAttribute('data-tour-active', opts.kind || 'site');

  const shades = {
    top: document.createElement('div'),
    bottom: document.createElement('div'),
    left: document.createElement('div'),
    right: document.createElement('div'),
  };
  Object.keys(shades).forEach(k => {
    const d = shades[k];
    d.className = 'ff-tour-shade ff-tour-shade-' + k;
    d.setAttribute('aria-hidden', 'true');
  });

  const ring = document.createElement('div');
  ring.className = 'ff-tour-ring';
  ring.setAttribute('aria-hidden', 'true');

  const card = document.createElement('section');
  card.className = 'ff-tour-card';
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', 'Тур: как пользоваться сайтом');
  card.setAttribute('aria-labelledby', 'ff-tour-title');
  card.setAttribute('data-tour-card', 'site-ui');
  card.innerHTML = `
    <div class="ff-tour-topline">
      <span class="ff-tour-badge">Тур по сайту</span>
      <span class="ff-tour-counter" data-tour-counter></span>
    </div>
    <div class="ff-tour-progress" aria-hidden="true"><span data-tour-bar></span></div>
    <h2 class="ff-tour-title" id="ff-tour-title" tabindex="-1" data-tour-title></h2>
    <p class="ff-tour-text" data-tour-text></p>
    <p class="ff-tour-kbd-hint">Можно нажать Esc, чтобы закрыть тур в любой момент</p>
    <div class="ff-tour-actions">
      <button type="button" class="btn btn-sm btn-secondary ff-tour-btn" data-tour-act="prev">Назад</button>
      <button type="button" class="btn btn-sm btn-ghost ff-tour-btn" data-tour-act="skip">Пропустить</button>
      <span class="ff-tour-actions-right">
        <button type="button" class="btn btn-sm btn-primary ff-tour-btn ff-tour-next-btn" data-tour-act="next">Далее →</button>
        <button type="button" class="btn btn-sm btn-primary ff-tour-btn ff-tour-finish-btn" data-tour-act="finish">Готово</button>
      </span>
    </div>`;

  // Слои затемнения закрывают страницу от случайных кликов по нецелевым элементам во время тура:
  const onShadeClick = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
  Object.values(shades).forEach(d => {
    d.addEventListener('click', onShadeClick);
    layer.appendChild(d);
  });
  layer.appendChild(ring);

  const s = {
    active: true,
    opts,
    steps: opts.steps.slice(),
    index: 0,
    currentTargets: [],
    highlightTarget: false,
    measureUntil: 0,
    rafId: 0,
    layer,
    shades,
    ring,
    card,
    counterEl: card.querySelector('[data-tour-counter]'),
    barEl: card.querySelector('[data-tour-bar]'),
    titleEl: card.querySelector('[data-tour-title]'),
    textEl: card.querySelector('[data-tour-text]'),
    prevBtn: card.querySelector('[data-tour-act="prev"]'),
    skipBtn: card.querySelector('[data-tour-act="skip"]'),
    nextBtn: card.querySelector('[data-tour-act="next"]'),
    finishBtn: card.querySelector('[data-tour-act="finish"]'),
    onScrollOrResize: null,
  };

  card.addEventListener('click', (ev) => {
    const t = ev.target instanceof Element ? ev.target.closest('[data-tour-act]') : null;
    if (t) {
      ev.preventDefault();
      ev.stopPropagation();
      const act = t.getAttribute('data-tour-act');
      if (!s.active) return;
      if (act === 'next') showStep(s, s.index + 1);
      else if (act === 'prev') showStep(s, s.index - 1);
      else if (act === 'skip') stopSiteTour('skip');
      else if (act === 'finish') stopSiteTour('finish');
    } else {
      // Обычный клик по тексту карточки не должен закрывать тур снаружи:
      ev.stopPropagation();
    }
  });

  s.onScrollOrResize = () => { if (s.active) paintGeometry(s); };
  window.addEventListener('scroll', s.onScrollOrResize, { passive: true, capture: true });
  window.addEventListener('resize', s.onScrollOrResize, { passive: true });

  activeState = s;
  root.appendChild(layer);
  root.appendChild(card);
  document.documentElement.classList.add('ff-tour-is-active');
  showStep(s, 0);
  return true;
}

/** Полностью удаляет тур из DOM и вызывает opts.onEnd(reason) ровно один раз. */
export function stopSiteTour(reason) {
  const s = activeState;
  if (!s || !s.active) return false;
  s.active = false;
  activeState = null;
  if (s.rafId && typeof window !== 'undefined') {
    try { window.cancelAnimationFrame(s.rafId); } catch (_e) { /* noop */ }
  }
  if (s.onScrollOrResize && typeof window !== 'undefined') {
    window.removeEventListener('scroll', s.onScrollOrResize, { capture: true });
    window.removeEventListener('resize', s.onScrollOrResize);
  }
  try { s.layer.remove(); } catch (_e) { /* noop */ }
  try { s.card.remove(); } catch (_e) { /* noop */ }
  if (typeof document !== 'undefined') {
    document.documentElement.classList.remove('ff-tour-is-active');
  }
  if (typeof s.opts.onEnd === 'function') {
    try { s.opts.onEnd(reason || 'skip'); } catch (err) { console.error('Tour onEnd error', err); }
  }
  return true;
}
