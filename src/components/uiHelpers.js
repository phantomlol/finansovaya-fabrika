// @ts-check
/**
 * Вспомогательные компоненты отрисовки сообщений движка (формат H.3 из 5 частей),
 * раскрываемых формул и групп показателей.
 */

import { esc, escKeepUnit, cleanMd, money } from './format.js';
import { icon } from './icons.js';

export function messageSeverityLabel(m) {
  const sev = m && m.severity;
  if (sev === 'error' || (m && m.blocksProgress)) return 'Блокирующая ошибка';
  if (sev === 'warning') return 'Предупреждение о риске';
  return 'Подсказка';
}

export function renderMessageCard(m, opts = {}) {
  if (!m) return '';
  // Если пришла просто строка (например элемент explanation.warnings в каком-то режиме):
  if (typeof m === 'string') {
    return `<div class="msg msg-info" role="note">
      <div class="msg-icon">${icon('info', 20)}</div>
      <div class="msg-body"><p class="msg-text">${escKeepUnit(m)}</p></div>
    </div>`;
  }
  const sev = m.severity === 'warning' ? 'warning' : (m.severity === 'info' ? 'info' : 'error');
  const iconName = sev === 'error' || sev === 'warning' ? 'alert' : 'info';
  const badgeText = sev === 'error' ? 'Блокирует продолжение' : (sev === 'warning' ? 'Риск — можно продолжить' : 'Полезно знать');
  const fieldAttr = m.field ? ` data-msg-field="${esc(m.field)}"` : '';

  let actionsHtml = '';
  if (opts.withFixButtons !== false) {
    const fixes = [];
    if (m.fixAction && m.fixAction.field) fixes.push(m.fixAction);
    for (const extra of (m.extraFixActions || [])) {
      if (extra && extra.field) fixes.push(extra);
    }
    if (fixes.length > 0) {
      actionsHtml = `<div class="msg-actions">${fixes.map(f =>
        `<button type="button" class="btn btn-sm btn-secondary-on-soft" data-action="apply-fix" data-field="${esc(f.field)}" data-value="${esc(f.value)}" data-focus-key="fix-${esc(m.code)}-${esc(f.field)}">${esc(f.label)}</button>`
      ).join('')}</div>`;
    }
  }
  const gotoPlanBtn = (opts.showFieldLink && m.field && opts.currentScreen !== 'planning')
    ? `<button type="button" class="btn btn-sm btn-text-dark" data-action="go-field-in-plan" data-field="${esc(m.field)}">Перейти к полю «${esc(fieldShortName(m.field))}»</button>`
    : '';

  return `<div class="msg msg-${sev}" role="${sev === 'error' ? 'alert' : 'note'}"${fieldAttr}>
    <div class="msg-icon">${icon(iconName, 20)}</div>
    <div class="msg-body">
      <div class="msg-head"><span class="msg-badge">${esc(badgeText)}</span></div>
      <p class="msg-title">${esc(m.title || 'Проверьте план')}</p>
      ${m.fact ? `<p class="msg-text">${escKeepUnit(cleanMd(m.fact))}</p>` : ''}
      ${m.consequence ? `<p class="msg-text"><strong>Что будет:</strong> ${escKeepUnit(cleanMd(m.consequence))}</p>` : ''}
      ${m.fixText ? `<p class="msg-text"><strong>Что можно сделать:</strong> ${escKeepUnit(cleanMd(m.fixText))}</p>` : ''}
      ${m.kitsDetail && !m.fact ? `<p class="msg-text muted">${escKeepUnit(m.kitsDetail)}</p>` : ''}
      ${actionsHtml}
      ${gotoPlanBtn}
    </div>
  </div>`;
}

export function fieldShortName(field) {
  const map = {
    price: 'Цена',
    production: 'План производства',
    purchaseRaw: 'Закупка сырья',
    ads: 'Рекламный бюджет',
    desiredReserve: 'Желаемый резерв',
    maintenance: 'Обслуживание',
    training: 'Обучение',
    takeLoan: 'Заём',
  };
  return map[field] || field || 'План';
}

export function renderRuleDetails(ruleText, summaryLabel = 'Правило и формула') {
  if (!ruleText) return '';
  return `<details class="rule-details" data-keep-key="rule-${esc(summaryLabel)}-${esc(String(ruleText).slice(0, 28))}">
    <summary>${icon('book', 15)} <span>${esc(summaryLabel)}</span></summary>
    <p class="rule-text">${escKeepUnit(cleanMd(ruleText))}</p>
  </details>`;
}
