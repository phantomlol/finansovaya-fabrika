// @ts-check
/**
 * Оригинальная плоская 2D-векторная модель мастерской настольных ламп «Люмен» (13.15–13.17).
 * Слои: стена, пол, полка сырья, сырьё, верстак, станок, лампа-продукт, коробки готовой продукции, знак доставки.
 * Три визуальных состояния:
 *  - 'start' («начало»)
 *  - 'active' («работающая мастерская» — после реального завершения хотя бы одного месяца)
 *  - 'upgraded' («улучшенная мастерская» — только при реальном улучшении процесса: trainingLevel > 0, обучение работников)
 * Коробки на полу отражают только наличие готового запаса условно (не точное количество штук — оно пишется текстом в карточке).
 */

export const WORKSHOP_STATE_LABELS = {
  start: 'Начало: мастерская готовится к первой партии',
  active: 'Работающая мастерская: производство идёт',
  upgraded: 'Улучшенная мастерская: команда прошла обучение',
};

export function workshopVisualState(game) {
  if (!game) return 'start';
  if ((game.trainingLevel || 0) > 0) return 'upgraded';
  if ((game.completedMonthIndices || []).length > 0 || (game.monthReports || []).length > 0) return 'active';
  return 'start';
}

export function workshopSceneSVG(game = null, opts = {}) {
  const state = opts.forceState || workshopVisualState(game);
  const hasFg = game ? (game.finishedGoods || 0) > 0 : false;
  const isActive = state === 'active' || state === 'upgraded';
  const isUpgraded = state === 'upgraded';
  const cls = `ws-svg ws-state-${state}${opts.compact ? ' ws-compact' : ''}`;

  // Подсветка рабочей лампы на верстаке: при работающей мастерской свет теплее, у новичка — светит настройка/одна лампа.
  return `<svg class="${cls}" viewBox="0 0 560 380" width="100%" xmlns="http://www.w3.org/2000/svg" role="${opts.decorative === false ? 'img' : 'presentation'}" aria-hidden="${opts.decorative === false ? 'false' : 'true'}" focusable="false">
  <!-- Слой 1: стена и окно -->
  <g id="ws-wall" data-layer="wall">
    <rect x="6" y="6" width="548" height="330" rx="18" fill="#EEF1EC" stroke="#24312D" stroke-width="2.2"/>
    <path d="M6 52h548M6 112h548M6 172h548M6 232h548" stroke="#D8DED9" stroke-width="2"/>
    <path d="M108 6v46M248 6v46M408 6v46M72 52v60M192 52v60M352 52v60M492 52v60" stroke="#D8DED9" stroke-width="1.6" opacity="0.8"/>
    <!-- Окно с тёплым дневным светом -->
    <g transform="translate(34,34)">
      <rect x="0" y="0" width="118" height="104" rx="6" fill="#FFFFFF" stroke="#24312D" stroke-width="2.4"/>
      <rect x="9" y="9" width="100" height="86" rx="2" fill="#EAF3F8"/>
      <circle cx="80" cy="30" r="15" fill="#D99A35" opacity="0.85"/>
      <path d="M9 72l24-20 22 15 28-21 26 20v22H9z" fill="#E6F0EC"/>
      <path d="M59 9v86M9 52h100" stroke="#FFFFFF" stroke-width="6"/>
      <path d="M59 9v86M9 52h100" stroke="#24312D" stroke-width="2"/>
      <rect x="-7" y="101" width="132" height="9" rx="3" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
    </g>
    <!-- Схематичный чертёж лампы на стене (без мелкого текста) -->
    <g transform="translate(228,32)">
      <rect x="0" y="0" width="86" height="96" rx="6" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
      <circle cx="43" cy="42" r="26" fill="#E6F0EC"/>
      <path d="M33 60l7-24h6l7 24z" fill="#D99A35" stroke="#24312D" stroke-width="2" stroke-linejoin="round"/>
      <path d="M43 60v14M33 75h20" stroke="#24312D" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M18 86h50" stroke="#596761" stroke-width="2" stroke-linecap="round"/>
    </g>
    <!-- Органайзер улучшенного процесса: появляется только в состоянии upgraded -->
    ${isUpgraded ? `<g id="ws-improved-board" transform="translate(334,30)">
      <rect x="0" y="0" width="168" height="96" rx="8" fill="#E6F0EC" stroke="#21685F" stroke-width="2.4"/>
      <circle cx="26" cy="26" r="8" fill="#FFFFFF" stroke="#24312D" stroke-width="1.8"/>
      <path d="M48 20h44M48 32h32M112 20h34M112 32h26" stroke="#21685F" stroke-width="4" stroke-linecap="round"/>
      <path d="M24 52v24M40 52v16l-6 10h12l-6-10" stroke="#24312D" stroke-width="3" stroke-linecap="round" fill="none"/>
      <rect x="62" y="52" width="14" height="30" rx="3" fill="#D99A35" stroke="#24312D" stroke-width="2"/>
      <rect x="88" y="56" width="24" height="24" rx="4" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
      <path d="M124 58l22 18M142 56l-14 22" stroke="#21685F" stroke-width="4" stroke-linecap="round"/>
      <circle cx="150" cy="18" r="8" fill="#27664E" stroke="#FFFFFF" stroke-width="2"/>
      <path d="M146 18l3 3 5-6" stroke="#FFFFFF" stroke-width="2" fill="none" stroke-linecap="round"/>
    </g>` : ''}
    <!-- Тёплый луч света из окна -->
    <polygon points="152,62 338,308 120,308 42,92" fill="#D99A35" opacity="${isActive ? '0.10' : '0.06'}"/>
  </g>

  <!-- Слой 2: пол -->
  <g id="ws-floor" data-layer="floor">
    <rect x="6" y="300" width="548" height="74" fill="#D8DED9"/>
    <line x1="6" y1="300" x2="554" y2="300" stroke="#24312D" stroke-width="2.6"/>
    <path d="M26 326h180M242 326h130M412 326h120M90 352h210M340 352h180" stroke="#596761" stroke-opacity="0.32" stroke-width="2" stroke-linecap="round"/>
    <!-- тень под верстаком -->
    <ellipse cx="270" cy="358" rx="168" ry="12" fill="#596761" opacity="0.12"/>
    <ellipse cx="466" cy="354" rx="62" ry="8" fill="#596761" opacity="0.14"/>
  </g>

  <!-- Слой 3: полка -->
  <g id="ws-shelf" data-layer="shelf">
    <rect x="32" y="192" width="172" height="11" rx="2" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
    <path d="M52 203v16l18-16M184 203v16l-18-16" fill="none" stroke="#24312D" stroke-width="2.2" stroke-linecap="round"/>
  </g>

  <!-- Слой 4: сырьё на полке и у стены -->
  <g id="ws-raw" data-layer="raw-materials">
    <!-- рулоны материала на полке -->
    <g transform="translate(46,146)">
      <rect x="0" y="10" width="30" height="36" rx="4" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
      <ellipse cx="15" cy="10" rx="15" ry="6" fill="#E6F0EC" stroke="#24312D" stroke-width="2"/>
      <rect x="34" y="2" width="30" height="44" rx="4" fill="#21685F" stroke="#24312D" stroke-width="2"/>
      <ellipse cx="49" cy="2" rx="15" ry="6" fill="#EEF1EC" stroke="#24312D" stroke-width="2"/>
      <rect x="68" y="14" width="28" height="32" rx="4" fill="#E6F0EC" stroke="#24312D" stroke-width="2"/>
      <ellipse cx="82" cy="14" rx="14" ry="5.5" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
    </g>
    <!-- заготовки абажуров на полке -->
    <path d="M156 178l9-22h16l9 22z" fill="#D99A35" stroke="#24312D" stroke-width="2" stroke-linejoin="round"/>
    <!-- пачки материала на полу слева -->
    <g transform="translate(34,256)">
      <rect x="0" y="26" width="54" height="24" rx="3" fill="#EEF1EC" stroke="#24312D" stroke-width="2"/>
      <rect x="6" y="12" width="52" height="16" rx="3" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
      <path d="M22 12v38M42 12v38" stroke="#21685F" stroke-width="2.2"/>
    </g>
  </g>

  <!-- Слой 5: верстак -->
  <g id="ws-workbench" data-layer="workbench">
    <rect x="128" y="256" width="14" height="98" rx="2" fill="#596761" stroke="#24312D" stroke-width="2"/>
    <rect x="320" y="256" width="14" height="98" rx="2" fill="#596761" stroke="#24312D" stroke-width="2"/>
    <rect x="112" y="238" width="242" height="22" rx="5" fill="#FFFFFF" stroke="#24312D" stroke-width="2.4"/>
    <rect x="140" y="266" width="170" height="36" rx="4" fill="#EEF1EC" stroke="#24312D" stroke-width="2"/>
    <path d="M160 281h24M266 281h24" stroke="#24312D" stroke-width="3" stroke-linecap="round"/>
    <!-- инструменты на верстаке -->
    <g transform="translate(288,222)">
      <path d="M0 12h22" stroke="#21685F" stroke-width="5" stroke-linecap="round"/>
      <rect x="-8" y="8" width="10" height="8" rx="2" fill="#C9654C" stroke="#24312D" stroke-width="1.8"/>
    </g>
  </g>

  <!-- Слой 6: станок (возле правого крыла верстака / отдельный узел оборудования) -->
  <g id="ws-machine" data-layer="machine" transform="translate(412,176)">
    <!-- фон станка -->
    <path d="M12 124V44a20 20 0 0 1 20-20h52a20 20 0 0 1 20 20v124H12z" fill="#21685F" stroke="#24312D" stroke-width="2.4"/>
    <path d="M86 28h10a16 16 0 0 1 16 16v108H86z" fill="#18574F" opacity="0.35"/>
    <rect x="2" y="78" width="112" height="14" rx="3" fill="#EEF1EC" stroke="#24312D" stroke-width="2.2"/>
    <rect x="24" y="42" width="52" height="28" rx="4" fill="#EEF1EC" stroke="#24312D" stroke-width="2"/>
    <circle cx="40" cy="56" r="6" fill="#D99A35" stroke="#24312D" stroke-width="1.8"/>
    <circle cx="62" cy="56" r="5" fill="${isActive ? '#27664E' : '#596761'}" stroke="#24312D" stroke-width="1.8"/>
    <path d="M100 40v34" stroke="#24312D" stroke-width="4" stroke-linecap="round"/>
    <circle cx="100" cy="38" r="6" fill="#C9654C" stroke="#24312D" stroke-width="2"/>
    <path d="M34 92v32h36V92" fill="none" stroke="#FFFFFF" stroke-width="3" opacity="0.55"/>
  </g>

  <!-- Слой 7: лампа-продукт на верстаке -->
  <g id="ws-lamps" data-layer="product-lamps">
    ${isActive ? `<ellipse cx="202" cy="200" rx="48" ry="38" fill="#D99A35" opacity="0.22"/>` : ''}
    <!-- собираемая настольная лампа на верстаке -->
    <g transform="translate(176,178)">
      <ellipse cx="26" cy="60" rx="21" ry="6" fill="#21685F" stroke="#24312D" stroke-width="2.2"/>
      <path d="M26 56V24l16-16" fill="none" stroke="#24312D" stroke-width="4.5" stroke-linecap="round"/>
      <path d="M26 56V24l16-16" fill="none" stroke="#21685F" stroke-width="2.2" stroke-linecap="round"/>
      <g transform="rotate(-18 48 10)">
        <path d="M32 16l7-18h18l7 18z" fill="#D99A35" stroke="#24312D" stroke-width="2.4" stroke-linejoin="round"/>
      </g>
    </g>
    <!-- вторая лампа слева на верстаке в рабочем/улучшенном состоянии -->
    ${isActive ? `<g transform="translate(244,184)">
      <ellipse cx="20" cy="54" rx="18" ry="5.5" fill="#21685F" stroke="#24312D" stroke-width="2.2"/>
      <path d="M20 50V22l12-10" fill="none" stroke="#24312D" stroke-width="4" stroke-linecap="round"/>
      <path d="M12 28l5-16h18l5 16z" fill="#D99A35" stroke="#24312D" stroke-width="2.4" stroke-linejoin="round"/>
    </g>` : ''}
    <!-- при улучшении: ровный стеллаж готовых ламп справа на малом столике -->
    ${isUpgraded ? `<g transform="translate(268,192)">
      <ellipse cx="16" cy="46" rx="14" ry="4.5" fill="#18574F" stroke="#24312D" stroke-width="2"/>
      <path d="M16 43V20" stroke="#24312D" stroke-width="3.5" stroke-linecap="round"/>
      <path d="M5 24l5-15h12l5 15z" fill="#D99A35" stroke="#24312D" stroke-width="2" stroke-linejoin="round"/>
    </g>` : ''}
  </g>

  <!-- Слой 8: коробки готовой продукции (условно отражают наличие запаса, не число штук) -->
  <g id="ws-boxes" data-layer="boxes">
    ${hasFg ? `<g transform="translate(356,318)">
      <path d="M0 22l20-12 36 8-22 13z" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
      <path d="M0 22l34 9v22l-34-8z" fill="#E6F0EC" stroke="#24312D" stroke-width="2"/>
      <path d="M34 31l22-13v21l-22 14z" fill="#D8DED9" stroke="#24312D" stroke-width="2"/>
      <g transform="translate(28,-24)">
        <path d="M0 16l18-10 30 7-19 10z" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
        <path d="M0 16l29 7v19l-29-6z" fill="#EEF1EC" stroke="#24312D" stroke-width="2"/>
        <path d="M29 23l19-10v18L29 42z" fill="#D8DED9" stroke="#24312D" stroke-width="2"/>
        <path d="M14 9l15 4" stroke="#D99A35" stroke-width="3" stroke-linecap="round"/>
      </g>
    </g>` : ''}
  </g>

  <!-- Слой 9: маленький знак доставки -->
  <g id="ws-delivery" data-layer="delivery-sign" transform="translate(476,252)">
    <rect x="26" y="22" width="7" height="78" fill="#596761" stroke="#24312D" stroke-width="1.8"/>
    <rect x="0" y="0" width="62" height="38" rx="6" fill="#FFFFFF" stroke="#21685F" stroke-width="2.4"/>
    <path d="M12 13h24v13H12zM36 18h9l5 8h-14z" fill="none" stroke="#21685F" stroke-width="2.2" stroke-linejoin="round"/>
    <circle cx="20" cy="28" r="4" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
    <circle cx="42" cy="28" r="4" fill="#FFFFFF" stroke="#24312D" stroke-width="2"/>
    <path d="M8 54h28" stroke="#D99A35" stroke-width="4" stroke-linecap="round"/>
  </g>
</svg>`;
}
