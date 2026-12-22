// @ts-check
/**
 * «Подсветка подсказки»:
 * игрок нажимает кнопку «Подсказка» (data-action="show-context-hint") — на странице мягко светится рамкой
 * конкретный блок (цель из CONTEXT_HINTS), блок плавно подводится в видимую часть экрана, а рядом с ним
 * всплывает компактная карточка с объяснением простыми словами, списком ориентиров и переходом к термину.
 *
 * Карточка подсказки НЕ модальная (role="region"), не перекрывает работу клавиш/черновика плана,
 * закрывается кнопкой «Понятно», крестиком, клавишей Esc или кликом по странице вне подсвеченного блока.
 */

import { CONTEXT_HINTS } from '../content/uiGuide.js';
import { esc } from '../components/format.js';
import { icon } from '../components/icons.js';

function findFirstVisible(selectors) {
  if (typeof document === 'undefined' || !selectors || !selectors.length) return null;
  for (const sel of selectors) {
    try {
      const nodes = document.querySelectorAll(sel);
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (!(el instanceof HTMLElement)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        const cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        return el;
      }
    } catch (_e) { /* пропускаем */ }
  }
  return null;
}

export function createContextHintController(deps) {
  const st = {
    open: false,
    key: '',
    el: null,
    targetEl: null,
    triggerRef: null,
    card: null,
    rafId: 0,
    onScrollOrResize: null,
    onDocClick: null,
  };

  function reduceMotion() {
    return deps && typeof deps.reduceMotion === 'function' ? Boolean(deps.reduceMotion()) : false;
  }

  function positionCard() {
    const c = st.card;
    if (!st.open || !c || typeof document === 'undefined') return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    const vh = window.innerHeight || document.documentElement.clientHeight || 768;
    const margin = 12;
    const w = Math.max(256, Math.min(420, vw - 24));
    c.style.width = Math.round(w) + 'px';
    c.style.left = '0px';
    c.style.top = '0px';
    const h = Math.min(vh - 24, c.getBoundingClientRect().height || 240);
    const maxX = Math.max(margin, vw - w - margin);
    const maxY = Math.max(margin, vh - h - margin);

    const t = (st.targetEl && document.contains(st.targetEl)) ? st.targetEl.getBoundingClientRect() : null;
    const tr = (st.triggerRef && document.contains(st.triggerRef)) ? st.triggerRef.getBoundingClientRect() : null;
    const okPlace = (x, y, allowTargetOverlap = false) => {
      if (x < margin - 1 || y < margin - 1 || x + w > vw - margin + 1 || y + h > vh - margin + 1) return null;
      const px = Math.max(margin, Math.min(maxX, x));
      const py = Math.max(margin, Math.min(maxY, y));
      if (tr) {
        const tx = Math.min(px + w, tr.right) - Math.max(px, tr.left);
        const ty = Math.min(py + h, tr.bottom) - Math.max(py, tr.top);
        if (tx > 2 && ty > 2) return null;
      }
      if (t && !allowTargetOverlap) {
        const ox = Math.min(px + w, t.right) - Math.max(px, t.left);
        const oy = Math.min(py + h, t.bottom) - Math.max(py, t.top);
        if (ox > 6 && oy > 6) return null;
      }
      return { x: px, y: py };
    };

    const cands = [];
    if (t) {
      const rightX = t.right + 16;
      const leftX = t.left - w - 16;
      // Справа от узкого блока (в той же высоте) — чтобы не закрывать цифры:
      if (t.height > vh * 0.45 || t.width < vw * 0.56) {
        cands.push({ x: rightX, y: t.top });
        cands.push({ x: leftX, y: t.top });
      }
      cands.push({ x: t.left, y: t.bottom + 14 });
      cands.push({ x: t.right - w, y: t.bottom + 14 });
      cands.push({ x: t.left, y: t.top - h - 14 });
      cands.push({ x: rightX, y: t.top });
      cands.push({ x: leftX, y: t.top });
    }

    // Сначала пробуем места, не перекрывающие ни цель, ни кнопку «?», которая вызвала подсказку:
    let place = null;
    for (const cnd of cands) {
      place = okPlace(cnd.x, cnd.y, false);
      if (place) break;
    }
    if (!place) {
      // Если цель крупнее экрана (например вся сетка из 3 карточек на телефоне), карточку подсказки
      // кладём компактным доком в свободный верх или низ окна — подальше от кнопки «?», чтобы её можно было сразу нажать ещё раз:
      const docks = [
        { x: maxX, y: maxY },
        { x: margin, y: maxY },
        { x: margin, y: margin },
        { x: maxX, y: margin },
        { x: Math.max(margin, (vw - w) / 2), y: maxY },
        { x: Math.max(margin, (vw - w) / 2), y: margin },
      ];
      for (const dk of docks) {
        place = okPlace(dk.x, dk.y, true);
        if (place) break;
      }
      if (!place) place = { x: Math.max(margin, vw - w - margin), y: Math.max(margin, vh - h - margin) };
    }
    c.style.left = Math.round(place.x) + 'px';
    c.style.top = Math.round(place.y) + 'px';
  }

  function close(opts = {}) {
    const restore = Boolean(opts.restoreFocus);
    if (!st.open && !st.el && !st.card) return false;
    st.open = false;
    if (st.rafId && typeof window !== 'undefined') {
      try { window.cancelAnimationFrame(st.rafId); } catch (_e) { /* noop */ }
      st.rafId = 0;
    }
    if (typeof window !== 'undefined') {
      if (st.onScrollOrResize) {
        window.removeEventListener('scroll', st.onScrollOrResize, { capture: true });
        window.removeEventListener('resize', st.onScrollOrResize);
      }
      if (st.onDocClick) {
        document.removeEventListener('click', st.onDocClick, true);
      }
    }
    st.onScrollOrResize = null;
    st.onDocClick = null;
    if (st.el) {
      try { st.el.classList.remove('ff-hint-focus'); } catch (_e) { /* noop */ }
      st.el = null;
    }
    st.targetEl = null;
    if (st.card) {
      try { st.card.remove(); } catch (_e) { /* noop */ }
      st.card = null;
    }
    if (restore && typeof document !== 'undefined') {
      const ref = st.triggerRef;
      st.triggerRef = null;
      let target = ref && ref.isConnected ? ref : null;
      if (!target && st.key) {
        try {
          target = document.querySelector(`[data-action="show-context-hint"][data-hint-key="${CSS.escape(st.key)}"]`);
        } catch (_e) { target = null; }
      }
      if (target && !target.disabled) {
        try { target.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
      }
    }
    st.key = '';
    st.triggerRef = null;
    return true;
  }

  function open(key, triggerEl) {
    if (typeof document === 'undefined') return false;
    const hint = CONTEXT_HINTS[key];
    if (!hint) return false;
    close({ restoreFocus: false });

    const target = findFirstVisible(hint.selector || []);
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;

    if (target) {
      const r = target.getBoundingClientRect();
      let hb = 16;
      try {
        const topEl = document.querySelector('.app-topbar');
        if (topEl) {
          const tr0 = topEl.getBoundingClientRect();
          if (tr0.height > 20 && tr0.height < vh * 0.35) hb = Math.max(16, Math.min(150, tr0.bottom));
        }
      } catch (_e) { hb = 16; }
      const marginTop = hb + 14;
      const alreadySeen = r.bottom > marginTop + 40 && r.top < vh - 56;
      // Если блок уже на экране (хотя бы его верхняя смысловая часть) — вообще не прокручиваем страницу:
      // человек смотрит туда, куда только что нажал. Иначе — минимально подводим блок, не унося кнопку вызова за шапку:
      if (!alreadySeen) {
        let deltaY = 0;
        if (r.top < marginTop) deltaY = r.top - marginTop;
        else if (r.top > vh - 120) deltaY = r.top - marginTop;
        else if (r.bottom > vh - 20 && r.height < vh * 0.75) deltaY = (r.bottom + 16) - vh;
        let nextY = Math.max(0, Math.round(window.scrollY + deltaY));
        // Страховка: кнопка «?», которую нажал человек, остаётся видимой ниже липкой шапки:
        if (triggerEl && document.contains(triggerEl)) {
          const tb0 = triggerEl.getBoundingClientRect();
          const dyPlanned = nextY - window.scrollY;
          const afterTop = tb0.top - dyPlanned;
          if (afterTop < marginTop) {
            nextY = Math.max(0, Math.round(window.scrollY + (tb0.top - marginTop)));
          }
        }
        try {
          window.scrollTo({ top: nextY, left: 0, behavior: reduceMotion() ? 'auto' : 'instant' });
        } catch (_e) {
          try { window.scrollTo(0, nextY); } catch (_e2) { /* noop */ }
        }
      }
      void vw;
    }

    const glowEl = target;
    if (glowEl) glowEl.classList.add('ff-hint-focus');

    const card = document.createElement('aside');
    card.className = 'ff-hint-popover';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Подсказка: ' + hint.title);
    card.setAttribute('data-hint-popover', key);
    card.innerHTML = `
      <div class="fhp-head">
        <span class="fhp-kicker">${icon('bulb', 16)}<span>Подсказка</span></span>
        <button type="button" class="btn btn-icon-close fhp-x" data-hint-act="close" aria-label="Закрыть подсказку">${icon('close', 18)}</button>
      </div>
      <h2 class="fhp-title" tabindex="-1">${esc(hint.title)}</h2>
      <p class="fhp-text">${esc(hint.text)}</p>
      ${hint.bullets && hint.bullets.length ? `<ul class="fhp-list">${hint.bullets.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
      <div class="fhp-actions">
        <button type="button" class="btn btn-primary btn-sm fhp-ok-btn" data-hint-act="close">Понятно</button>
        ${hint.term ? `<button type="button" class="btn btn-secondary btn-sm fhp-term-btn" data-hint-act="term" data-term="${esc(hint.term)}">${icon('book', 16)}<span>Термин «${esc(hint.term)}»</span></button>` : ''}
      </div>`;

    card.addEventListener('click', (ev) => {
      const btn = ev.target instanceof Element ? ev.target.closest('[data-hint-act]') : null;
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();
      const act = btn.getAttribute('data-hint-act');
      if (act === 'term') {
        const term = btn.getAttribute('data-term') || '';
        close({ restoreFocus: false });
        if (deps && typeof deps.openTerm === 'function') deps.openTerm(term);
      } else {
        close({ restoreFocus: true });
      }
    });

    st.open = true;
    st.key = key;
    st.el = glowEl;
    st.targetEl = target || glowEl;
    st.triggerRef = triggerEl || null;
    st.card = card;

    document.body.appendChild(card);
    // Следим за прокруткой и ресайзом, пока подсказка открыта — свечение и рамка всегда на своём блоке:
    st.onScrollOrResize = () => {
      if (!st.open) return;
      if (st.targetEl && !document.contains(st.targetEl)) {
        close({ restoreFocus: false });
        return;
      }
      positionCard();
    };
    window.addEventListener('scroll', st.onScrollOrResize, { passive: true, capture: true });
    window.addEventListener('resize', st.onScrollOrResize, { passive: true });

    st.onDocClick = (ev) => {
      if (!st.open) return;
      const t = ev.target instanceof Element ? ev.target : null;
      if (!t) return;
      // Клики по любой кнопке «Подсказка» обрабатывает основной делегатор show-context-hint (откроет другую или закроет текущую):
      if (t.closest && t.closest('button[data-action="show-context-hint"]')) return;
      if (st.card && st.card.contains(t)) return;
      if (st.targetEl && st.targetEl.contains(t) && !(t.closest && t.closest('[data-action]') && t.closest('[data-action]') !== triggerEl)) {
        // Клик внутрь подсвеченного блока оставляет подсказку открытой (кроме клика по кнопке-действию — закроем мягко):
        if (!(t.closest('[data-action]'))) return;
      }
      close({ restoreFocus: false });
    };
    setTimeout(() => {
      if (st.open && st.onDocClick) document.addEventListener('click', st.onDocClick, true);
    }, 0);

    positionCard();
    const title = card.querySelector('.fhp-title');
    if (title) {
      try { title.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
    }
    // Дополнительные кадры позиционирования после плавной прокрутки к блоку:
    const startedAt = Date.now();
    const follow = () => {
      if (!st.open) return;
      positionCard();
      if (Date.now() - startedAt < 550) st.rafId = window.requestAnimationFrame(follow);
    };
    st.rafId = window.requestAnimationFrame(follow);

    if (deps && typeof deps.announce === 'function') {
      deps.announce('Подсказка открыта: ' + hint.title);
    }
    return true;
  }

  function isOpen() {
    return Boolean(st.open);
  }

  function getKey() {
    return st.open ? st.key : '';
  }

  return { open, close, isOpen, getKey, position: positionCard };
}
