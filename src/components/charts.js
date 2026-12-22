// @ts-check
/**
 * Единый стиль честных линейных графиков в inline SVG (§12.7, §13.10):
 *  - шкала всегда включает ноль (не увеличивает обычное изменение визуально);
 *  - явная подписанная нулевая линия на всех четырёх графиках;
 *  - сплошная линия с маркерами — факт по завершённым месяцам (никакого смешения с прогнозом);
 *  - точки доступны с клавиатуры (Tab + Enter/Space) и касанием/кликом — значение выводится текстом в панели под графиком;
 *  - под каждым графиком есть раскрываемая таблица тех же данных «Показать данные таблицей».
 */

import { esc, fmtNum, fmtUE, escKeepUnit } from './format.js';

function niceTicks(min, max, count = 4) {
  if (max === min) return [min];
  const span = max - min;
  const rawStep = span / count;
  const pow = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / pow;
  const step = (norm >= 5 ? 5 : norm >= 2 ? 2 : 1) * pow;
  const ticks = [];
  const start = Math.ceil(min / step) * step;
  for (let v = start; v <= max + step * 0.001; v += step) {
    ticks.push(Math.round(v * 100) / 100);
  }
  return ticks;
}

export function lineChartCard(cfg) {
  const { id, title, unitLabel, points, color = '#21685F', zeroLabel = '0 УЕ' } = cfg;
  const W = 640, H = 300;
  const padL = 86, padR = 26, padT = 24, padB = 54;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  if (!points || points.length === 0) {
    return `<article class="card chart-card" id="chart-${esc(id)}" data-focus-anchor="chart-${esc(id)}">
      <h3 class="chart-title">${esc(title)}</h3>
      <p class="muted chart-sub">Единица измерения: ${esc(unitLabel)}. Завершённых месяцев пока нет.</p>
      <div class="empty-mini">
        <p><strong>Данных для графика пока нет.</strong></p>
        <p class="muted">График появится автоматически после завершения первого месяца. Здесь будут только фактические цифры завершённых ходов.</p>
      </div>
    </article>`;
  }

  const values = points.map(p => Number(p.value) || 0);
  let yMin = Math.min(0, ...values);
  let yMax = Math.max(0, ...values);
  if (yMin === yMax) {
    // Все значения равны: оставляем щедрый симметричный контекст вокруг уровня (включая 0).
    const padVal = Math.max(100, Math.abs(yMax) * 0.2);
    yMin = Math.min(0, yMin - (yMin > 0 ? 0 : padVal));
    yMax = yMax + padVal;
  } else {
    const margin = (yMax - yMin) * 0.12;
    if (yMin >= 0) yMin = 0; // никогда не обрезаем ноль внизу для денег
    else yMin -= margin;
    yMax += margin;
  }
  const n = points.length;
  const xOf = (i) => n === 1 ? padL + plotW / 2 : padL + (plotW * i) / (n - 1);
  const yOf = (v) => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
  const yZero = yOf(0);

  const ticks = niceTicks(yMin, yMax, 4);
  const gridSvg = ticks.map(t => {
    const y = yOf(t).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="chart-grid"/>
      <text x="${padL - 10}" y="${Number(y) + 4}" text-anchor="end" class="chart-axis-label">${esc(fmtNum(t, 0))}</text>`;
  }).join('');

  const poly = points.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.value).toFixed(1)}`).join(' ');
  const xLabels = points.map((p, i) => {
    const x = xOf(i).toFixed(1);
    return `<text x="${x}" y="${H - 22}" text-anchor="middle" class="chart-axis-label">${esc(p.shortLabel || `М${p.monthIndex}`)}</text>`;
  }).join('');

  const markers = points.map((p, i) => {
    const cx = xOf(i).toFixed(1);
    const cy = yOf(p.value).toFixed(1);
    const isNeg = p.value < -0.005;
    const signText = isNeg ? `минус ${fmtUE(Math.abs(p.value))}` : fmtUE(p.value);
    const aria = `${p.fullLabel || p.label}: ${signText}`;
    return `<g class="chart-point" data-action="chart-point" data-chart="${esc(id)}" data-idx="${i}" tabindex="0" role="button" aria-label="${esc(aria)}">
      <circle cx="${cx}" cy="${cy}" r="14" fill="transparent" stroke="none"/>
      <circle cx="${cx}" cy="${cy}" r="5" fill="${color}" stroke="#FFFFFF" stroke-width="2" class="chart-dot"/>
    </g>`;
  }).join('');

  const last = points[n - 1];
  const minP = points.reduce((a, b) => (b.value < a.value ? b : a), points[0]);
  const maxP = points.reduce((a, b) => (b.value > a.value ? b : a), points[0]);
  const descText = `Период: ${points[0].label} — ${last.label}. Всего точек факта: ${n}. Минимальное значение ${fmtNum(minP.value, 2)} ${unitLabel} в ${minP.label.toLowerCase()}, максимальное ${fmtNum(maxP.value, 2)} ${unitLabel} (${maxP.label.toLowerCase()}). Все числа также приведены в таблице ниже.`;

  const rows = points.map(p => {
    const valText = p.value < -0.005 ? `−${fmtUE(Math.abs(p.value))}` : fmtUE(p.value);
    return `<tr><th scope="row">${esc(p.label)}</th><td class="num-col">${esc(valText)}</td></tr>`;
  }).join('');

  return `<article class="card chart-card" id="chart-${esc(id)}" data-focus-anchor="chart-${esc(id)}">
    <h3 class="chart-title">${esc(title)}</h3>
    <p class="muted chart-sub">Единица: ${esc(unitLabel)} · Период: ${points[0].label.toLowerCase()} — ${last.label.toLowerCase()} · Данные: факт завершённых месяцев</p>
    <div class="chart-wrap">
      <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-labelledby="ct-${esc(id)}" aria-describedby="cd-${esc(id)}">
        <title id="ct-${esc(id)}">${esc(title)}</title>
        <desc id="cd-${esc(id)}">${esc(descText)}</desc>
        ${gridSvg}
        <!-- Нулевая линия -->
        <line x1="${padL}" y1="${yZero.toFixed(1)}" x2="${W - padR}" y2="${yZero.toFixed(1)}" class="chart-zero"/>
        <text x="${W - padR}" y="${(yZero - 6).toFixed(1)}" text-anchor="end" class="chart-zero-label">${esc(zeroLabel)}</text>
        ${points.length > 1 ? `<polyline points="${poly}" fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
        ${markers}
        ${xLabels}
        <text x="${padL}" y="${H - 4}" class="chart-axis-note">Месяцы кампании (факт)</text>
      </svg>
    </div>
    <ul class="chart-legend" aria-label="Легенда">
      <li><span class="legend-line" style="background:${color}"></span> Факт на конец месяца</li>
      <li><span class="legend-zero"></span> Нулевая линия (0 УЕ)</li>
    </ul>
    <div class="chart-readout" id="chart-readout-${esc(id)}" aria-live="polite">
      <span class="muted">Последняя точка:</span> <strong>${esc(last.label)}</strong> — <span class="num">${last.value < -0.005 ? `−${fmtUE(Math.abs(last.value))}` : fmtUE(last.value)}</span>. <span class="muted">Нажмите на точку графика или выберите её клавишей Tab, чтобы увидеть значение.</span>
    </div>
    <details class="data-table-details" data-keep-key="table-${esc(id)}">
      <summary>Показать данные таблицей</summary>
      <div class="simple-table-wrap">
        <table class="simple-table compact-table">
          <thead><tr><th scope="col">Период</th><th scope="col" class="num-col">Значение</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </details>
  </article>`;
}

/** Текстовая строка выбранной точки графика (для клика/касания/Enter/Space). */
export function formatPointReadout(point) {
  if (!point) return '';
  const valText = point.value < -0.005 ? `−${fmtUE(Math.abs(point.value))}` : fmtUE(point.value);
  return `${point.label}: ${valText}`;
}

export { escKeepUnit };
