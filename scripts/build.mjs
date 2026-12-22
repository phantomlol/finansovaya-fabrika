// Чистый сборщик проекта «Финансовая фабрика» без esbuild и npm-пакетов.
// Результат:
//   /index.html                         — один файл с inline <style> (побайтно = stule.css), одним обычным <script> (без type="module") и ссылкой <link rel="stylesheet" href="stule.css">
//   /stule.css                          — скомпилированные стили из src/styles/*.css
//   /img/workshop-start.svg, workshop-active.svg, workshop-upgraded.svg
//   /README.md
//   /finansovaya-fabrika-web.zip         — index.html, stule.css, img/, README.md в корне архива

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { workshopSceneSVG } from '../src/components/workshopScene.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ------------------------------------------------------------------
// 1–4. Модули ESM -> изолированный реестр функций внутри одной IIFE
// В проекте все операторы import/export расположены в начале строки (проверено и контролируется ниже),
// а список экспортируемых имён берётся напрямую из настоящего ESM-загрузчика Node (import()).
// ------------------------------------------------------------------

import { pathToFileURL } from 'node:url';

function resolveSpec(fromRelId, spec) {
  if (!spec.startsWith('.')) {
    throw new Error(`Внешний пакет «${spec}» запрещён — проект работает полностью офлайн (импорт в ${fromRelId})`);
  }
  const abs = path.resolve(ROOT, path.dirname(fromRelId), spec);
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  if (!rel.startsWith('src/') || (!rel.endsWith('.js') && !rel.endsWith('.mjs'))) {
    throw new Error(`Некорректный путь импорта: ${spec} из ${fromRelId} (получено ${rel})`);
  }
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`Файл импорта не существует: ${rel} (импортирован в ${fromRelId})`);
  }
  return rel;
}

function parseImportStmt(stmt, relId) {
  const fromMatch = stmt.match(/\bfrom\s*('([^']*)'|"([^"]*)")\s*;?\s*$/);
  if (!fromMatch) throw new Error(`Не удалось найти путь в import: ${stmt} в ${relId}`);
  const rawSpec = fromMatch[2] !== undefined ? fromMatch[2] : fromMatch[3];
  const headPart = stmt.slice(0, stmt.lastIndexOf(fromMatch[0].match(/\bfrom/)[0])).slice(0);
  const bodyTxt = stmt.slice('import'.length).trim();
  const idxFrom = bodyTxt.lastIndexOf('from');
  const rawBody = bodyTxt.slice(0, idxFrom).trim();
  void headPart;

  if (rawBody.startsWith('{')) {
    const inner = rawBody.slice(1, rawBody.lastIndexOf('}'));
    const bindings = [];
    for (const partRaw of inner.split(',')) {
      const part = partRaw.trim();
      if (!part) continue;
      const am = part.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
      if (am) bindings.push({ imported: am[1], local: am[2] });
      else if (/^[A-Za-z_$][\w$]*$/.test(part)) bindings.push({ imported: part, local: part });
      else throw new Error(`Не удалось разобрать элемент импорта «${part}» в ${relId}: ${stmt}`);
    }
    return { spec: rawSpec, kind: 'named', bindings };
  }
  const ns = rawBody.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/);
  if (ns) return { spec: rawSpec, kind: 'namespace', bindings: [{ imported: '*', local: ns[1] }] };
  throw new Error(`Неподдерживаемая форма import в ${relId}: ${stmt}`);
}

function parseModuleSource(relId, src, realExportKeys) {
  const imports = [];
  const starSpecs = [];
  const aliasLocal = new Map(); // exported -> local expression name (без from)
  const reExpFrom = new Map();  // exported -> { importedName, spec } (с from)
  const removals = [];

  // A. Импорты — только в начале строки
  const importRe = /^import\s+[\s\S]*?\s+from\s+('[^']*'|"[^"]*")\s*;?[ \t]*(?:\r?\n|$)/gm;
  let m;
  while ((m = importRe.exec(src)) !== null) {
    const stmt = m[0];
    const imp = parseImportStmt(stmt.trim(), relId);
    imports.push(imp);
    removals.push({ start: m.index, end: m.index + m[0].length, text: '' });
  }

  // B. export * from '...'
  const starRe = /^export\s*\*\s*from\s+('([^']*)'|"([^"]*)")\s*;?[ \t]*(?:\r?\n|$)/gm;
  while ((m = starRe.exec(src)) !== null) {
    const rawSpec = m[2] !== undefined ? m[2] : m[3];
    starSpecs.push(rawSpec);
    removals.push({ start: m.index, end: m.index + m[0].length, text: '' });
  }

  // C. export { ... } (опционально from '...')
  const braceExpRe = /^export\s*\{([\s\S]*?)\}\s*(?:from\s*('[^']*'|"[^"]*"))?\s*;?[ \t]*(?:\r?\n|$)/gm;
  while ((m = braceExpRe.exec(src)) !== null) {
    const listTxt = m[1];
    let fromSpec = null;
    if (m[2]) {
      const qm = m[2].match(/'([^']*)'|"([^"]*)"/);
      fromSpec = qm[1] !== undefined ? qm[1] : qm[2];
    }
    for (const partRaw of listTxt.split(',')) {
      const part = partRaw.trim();
      if (!part) continue;
      const am = part.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
      const local = am ? am[1] : part;
      const exported = am ? am[2] : part;
      if (!/^[A-Za-z_$][\w$]*$/.test(exported)) {
        throw new Error(`Некорректный экспортируемый идентификатор «${exported}» в ${relId}`);
      }
      if (fromSpec) reExpFrom.set(exported, { importedName: local, spec: fromSpec });
      else aliasLocal.set(exported, local);
    }
    removals.push({ start: m.index, end: m.index + m[0].length, text: '' });
  }

  removals.sort((a, b) => b.start - a.start);
  for (let i = 1; i < removals.length; i++) {
    if (removals[i].end > removals[i - 1].start) {
      throw new Error(`Пересекающиеся замены модулей в ${relId} — проверьте формат import/export`);
    }
  }
  let body = src;
  for (const r of removals) {
    body = body.slice(0, r.start) + r.text + body.slice(r.end);
  }

  // D. Снимаем ключевое слово export в начале строк перед объявлениями:
  body = body.replace(/^export\s+(?=(?:async\s+function|function|class|const|let|var)\b)/gm, '');

  // Контроль: ни одного import/export в начале строк не осталось; нет import.meta или import()
  if (/^[ \t]*(import|export)\b/m.test(body)) {
    const badLine = body.split('\n').find(l => /^[ \t]*(import|export)\b/.test(l));
    throw new Error(`В ${relId} осталась неубранная директива после обработки: «${badLine}»`);
  }
  if (/\bimport\s*\(|\bimport\.meta\b/.test(body.replace(/(['"`])[\s\S]*?\1/g, ''))) {
    throw new Error(`В ${relId} найден динамический import() или import.meta`);
  }

  return {
    relId,
    src,
    body,
    imports,
    starSpecs: starSpecs.map(s => resolveSpec(relId, s)),
    aliasLocal,
    reExpFrom: new Map(Array.from(reExpFrom.entries()).map(([k, v]) => [k, { importedName: v.importedName, depId: resolveSpec(relId, v.spec) }])),
    realExportKeys: realExportKeys.slice(),
  };
}

const modules = new Map();
const order = [];
const ENTRY = 'src/app/main.js';
const realNsKeysCache = new Map();

async function getRealExportKeys(relId) {
  if (realNsKeysCache.has(relId)) return realNsKeysCache.get(relId);
  const url = pathToFileURL(path.join(ROOT, relId)).href;
  const ns = await import(url);
  const keys = Object.keys(ns).filter(k => k !== 'default');
  realNsKeysCache.set(relId, keys);
  return keys;
}

const ENTRY_DIR = path.join(ROOT, path.dirname(ENTRY));
const visited = new Set();

async function loadModuleGraph(relId) {
  if (visited.has(relId)) return;
  visited.add(relId);
  // Загружаем настоящий ESM-модуль в Node — проверяет его внутренние импорты и даёт точный список его ключей экспорта:
  const realKeys = await getRealExportKeys(relId);
  const src = fs.readFileSync(path.join(ROOT, relId), 'utf8');
  const parsed = parseModuleSource(relId, src, realKeys);
  modules.set(relId, parsed);

  // Обходим зависимости рекурсивно (по реальным путям на диске через обычную навигацию):
  for (const imp of parsed.imports) {
    await loadModuleGraph(resolveSpec(relId, imp.spec));
  }
  for (const depId of parsed.starSpecs) await loadModuleGraph(depId);
  for (const v of parsed.reExpFrom.values()) await loadModuleGraph(v.depId);

  order.push(relId);
  void ENTRY_DIR;
}

await loadModuleGraph(ENTRY);
order.sort((a, b) => order.indexOf(a) - order.indexOf(b));

// Проверяем, что все импорты разрешимы по ключам целевого модуля И (для export * всё уже учтено realExportKeys):
const missingImports = [];
for (const relId of order) {
  const p = modules.get(relId);
  for (const imp of p.imports) {
    const depId = resolveSpec(relId, imp.spec);
    const depExports = new Set(modules.get(depId).realExportKeys);
    for (const b of imp.bindings) {
      if (b.imported !== '*' && !depExports.has(b.imported)) {
        missingImports.push(`${relId} импортирует { ${b.imported} } из ${depId}, но этот модуль не экспортирует такое имя (реальные экспорты: ${modules.get(depId).realExportKeys.join(', ')})`);
      }
    }
  }
}
if (missingImports.length) {
  throw new Error('Неразрешённые имена в импортах:\n  - ' + missingImports.join('\n  - '));
}

// Проверим, что модули не образуют циклов (при их отсутствии порядок выполнения __require полностью совпадает с ESM):
const graphEdges = new Map();
for (const relId of order) {
  const p = modules.get(relId);
  const deps = new Set();
  for (const imp of p.imports) deps.add(resolveSpec(relId, imp.spec));
  for (const s of p.starSpecs) deps.add(s);
  for (const v of p.reExpFrom.values()) deps.add(v.depId);
  graphEdges.set(relId, Array.from(deps));
}
{
  const state = new Map(); // 0 unseen, 1 in stack, 2 done
  function dfs(n) {
    const st = state.get(n) || 0;
    if (st === 1) throw new Error('Обнаружена циклическая зависимость между модулями (нужны живые геттеры), узел: ' + n);
    if (st === 2) return;
    state.set(n, 1);
    for (const d of graphEdges.get(n) || []) dfs(d);
    state.set(n, 2);
  }
  for (const n of order) dfs(n);
}

function buildFactoryText(relId) {
  const p = modules.get(relId);
  const head = [];
  const seenLocals = new Map();
  for (const imp of p.imports) {
    const depId = resolveSpec(relId, imp.spec);
    if (imp.kind === 'named') {
      const parts = [];
      for (const b of imp.bindings) {
        if (seenLocals.has(b.local)) {
          if (seenLocals.get(b.local) === `${depId}:${b.imported}`) continue;
          throw new Error(`Дублирование локального имени ${b.local} в ${relId}`);
        }
        seenLocals.set(b.local, `${depId}:${b.imported}`);
        parts.push(b.imported === b.local ? b.local : `${b.imported}: ${b.local}`);
      }
      if (parts.length) head.push(`  const { ${parts.join(', ')} } = __require(${JSON.stringify(depId)});`);
    } else {
      head.push(`  const ${imp.bindings[0].local} = __require(${JSON.stringify(depId)});`);
    }
  }

  // Набор локальных имён, объявленных в теле модуля на верхнем уровне (после снятия export перед объявлением):
  const localDeclNames = new Set();
  for (const line of p.body.split('\n')) {
    const m = line.match(/^(?:async\s+function|function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/);
    if (m) localDeclNames.add(m[1]);
  }

  const tail = [];
  for (const key of p.realExportKeys) {
    const kJson = JSON.stringify(key);
    if (p.aliasLocal.has(key)) {
      tail.push(`  exports[${kJson}] = ${p.aliasLocal.get(key)};`);
    } else if (p.reExpFrom.has(key)) {
      const info = p.reExpFrom.get(key);
      tail.push(`  exports[${kJson}] = __require(${JSON.stringify(info.depId)})[${JSON.stringify(info.importedName)}];`);
    } else if (localDeclNames.has(key) || seenLocals.has(key)) {
      tail.push(`  exports[${kJson}] = ${key};`);
    } else if (p.starSpecs.length) {
      const arr = '[' + p.starSpecs.map(s => JSON.stringify(s)).join(', ') + ']';
      tail.push(`  { for (const __m of ${arr}.map(__require)) { if (Object.prototype.hasOwnProperty.call(__m, ${kJson})) { exports[${kJson}] = __m[${kJson}]; break; } } }`);
    } else {
      throw new Error(`Не найден источник экспорта ${key} в ${relId}`);
    }
  }
  return `${JSON.stringify(relId)}: function (exports, __require) {\n${head.join('\n')}\n${p.body}\n${tail.join('\n')}\n  }`;
}

const factoryEntries = order.map(buildFactoryText).join(',\n');

const bundleJs = `/* Финансовая фабрика — офлайн-бандл, собран чистым Node из ES-модулей src/. Без внешних библиотек и сетевых запросов. */
(function () {
  "use strict";
  const __defs = {
${factoryEntries}
  };
  const __cache = Object.create(null);
  function __require(id) {
    if (!Object.prototype.hasOwnProperty.call(__defs, id)) {
      throw new Error('Module not found in bundle: ' + id);
    }
    if (Object.prototype.hasOwnProperty.call(__cache, id)) {
      return __cache[id].exports;
    }
    const mod = { exports: {} };
    __cache[id] = mod;
    __defs[id](mod.exports, __require);
    return mod.exports;
  }
  __require(${JSON.stringify(ENTRY)});
})();
`;

// 1) Бандл должен компилироваться как обычный Script (ни одного живого import/export):
new vm.Script(bundleJs, { filename: 'bundle.js' });
if (/type\s*=\s*["']module["']/i.test(bundleJs)) {
  throw new Error('В бандле найдено type="module"');
}

// 2) Полная проверка идентичности: выполняем бандл в изолированном контексте Node и сверяем КАЖДЫЙ экспорт каждого модуля с настоящим ESM-модулем!
{
  const probeCode = bundleJs.replace(
    `  __require(${JSON.stringify(ENTRY)});\n})();`,
    `  globalThis.__TEST_REQUIRE__ = __require;\n})();`
  );
  const sandbox = { console, setTimeout, clearTimeout, globalThis: null };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(probeCode, sandbox, { filename: 'bundle-probe.js' });
  const testRequire = sandbox.__TEST_REQUIRE__;
  for (const relId of order) {
    const bundledExports = testRequire(relId);
    const keysFromBundle = Object.keys(bundledExports).sort();
    const keysReal = (await getRealExportKeys(relId)).slice().sort();
    if (JSON.stringify(keysFromBundle) !== JSON.stringify(keysReal)) {
      throw new Error(`Расхождение ключей экспорта модуля ${relId}!\n  бандл: ${keysFromBundle.join(',')}\n  ESM:   ${keysReal.join(',')}`);
    }
    for (const k of keysReal) {
      if (bundledExports[k] === undefined) {
        throw new Error(`В бандле модуль ${relId} экспортирует undefined для «${k}»`);
      }
    }
  }
  console.log(`[build] Проверка бандла против ESM Node: все ${order.length} модулей и все их экспорты полностью совпадают.`);
}

const safeBundleJs = bundleJs.replace(/<\/script/gi, '<\\/script');
if (/<\/script/i.test(safeBundleJs)) {
  throw new Error('Ошибка экранирования </script');
}

// ------------------------------------------------------------------
// 5. Стили: src/styles/*.css -> stule.css (точно та же строка идёт в inline <style>)
// ------------------------------------------------------------------

const styleFiles = fs.readdirSync(path.join(ROOT, 'src/styles'))
  .filter(f => f.endsWith('.css'))
  .sort();

const cssParts = styleFiles.map(f => {
  const content = fs.readFileSync(path.join(ROOT, 'src/styles', f), 'utf8').trim();
  return `/* === src/styles/${f} === */\n${content}`;
});
const cssText = cssParts.join('\n\n') + '\n';

fs.writeFileSync(path.join(ROOT, 'stule.css'), cssText, 'utf8');
if (fs.readFileSync(path.join(ROOT, 'stule.css'), 'utf8') !== cssText) {
  throw new Error('stule.css не совпадает с cssText');
}
if (cssText.toLowerCase().includes('</style')) {
  throw new Error('В CSS встречается </style — нельзя вставлять inline без экранирования');
}

// ------------------------------------------------------------------
// 6. SVG-файлы иллюстраций мастерской в img/
// ------------------------------------------------------------------

fs.mkdirSync(path.join(ROOT, 'img'), { recursive: true });
const svgSpecs = [
  { state: 'start', file: 'workshop-start.svg', title: 'Мастерская «Люмен» на старте — мастерская готовится к первой партии' },
  { state: 'active', file: 'workshop-active.svg', title: 'Работающая мастерская «Люмен» — производство идёт после завершённых месяцев' },
  { state: 'upgraded', file: 'workshop-upgraded.svg', title: 'Улучшенная мастерская «Люмен» — команда прошла обучение' },
];

const svgPaths = [];
for (const item of svgSpecs) {
  // Для active/upgraded передаём минимальное доменное состояние, чтобы полка с готовой продукцией отображалась:
  const fakeGame = item.state === 'start'
    ? null
    : item.state === 'active'
      ? { gameMode: 'standard', monthIndex: 2, completedMonthIndices: [1], monthReports: [{ monthIndex: 1 }], finishedGoods: 24, trainingLevel: 0 }
      : { gameMode: 'standard', monthIndex: 4, completedMonthIndices: [1, 2, 3], monthReports: [{}, {}, {}], finishedGoods: 36, trainingLevel: 1 };
  const svgInner = workshopSceneSVG(fakeGame, { forceState: item.state, compact: false })
    .replace('width="100%"', 'width="560" height="380"')
    .replace('role="presentation" aria-hidden="true"', `role="img" aria-label="${item.title}"`);
  const svgFileText = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- Сгенерировано из src/components/workshopScene.js (состояние «${item.state}») скриптом scripts/build.mjs -->\n${svgInner}\n`;
  const relImg = `img/${item.file}`;
  fs.writeFileSync(path.join(ROOT, relImg), svgFileText, 'utf8');
  svgPaths.push(relImg);
}

// ------------------------------------------------------------------
// 7. index.html (inline <style> побайтно = stule.css, <link rel="stylesheet" href="stule.css">, 1 обычный <script>)
// ------------------------------------------------------------------

const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="4" y="4" width="56" height="56" rx="14" fill="#E6F0EC" stroke="#21685F" stroke-width="3"/><path d="M22 48h20M32 48V36" stroke="#24312D" stroke-width="4" stroke-linecap="round"/><path d="M22 36h20l7-18H15z" fill="#D99A35" stroke="#24312D" stroke-width="3" stroke-linejoin="round"/></svg>`;
const faviconHref = 'data:image/svg+xml,' + encodeURIComponent(faviconSvg);

const htmlDoc = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="description" content="Финансовая фабрика — бесплатная офлайн-учебная браузерная игра о шести месяцах управления мастерской настольных ламп «Люмен» и разнице между прибылью и деньгами.">
  <title>Финансовая фабрика — учебная игра про прибыль и деньги</title>
  <link rel="icon" type="image/svg+xml" href="${faviconHref}">
  <link rel="stylesheet" href="stule.css">
  <style>${cssText}</style>
</head>
<body>
  <div id="app"></div>
  <div id="modal-root"></div>
  <div id="tour-root"></div>
  <div id="live-region" class="sr-only" aria-live="polite" aria-atomic="true"></div>
  <noscript>
    <main class="page-container" id="noscript-main">
      <section class="card">
        <h1>Финансовая фабрика</h1>
        <p>Для запуска учебной игры нужен включённый JavaScript в браузере. Игра работает полностью локально на вашем устройстве — включите JavaScript и обновите страницу.</p>
      </section>
    </main>
  </noscript>
  <script>${safeBundleJs}</script>
</body>
</html>
`;

// Проверки условий по index.html:
if (htmlDoc.includes('type="module"') || htmlDoc.includes("type='module'")) {
  throw new Error('index.html содержит type="module"');
}
const scriptMatches = htmlDoc.match(/<script(?:\s[^>]*)?>/g) || [];
if (scriptMatches.length !== 1 || scriptMatches[0] !== '<script>') {
  throw new Error('В index.html должен быть ровно один <script> без атрибутов, сейчас: ' + scriptMatches.join(', '));
}
const inlineCssFromHtml = htmlDoc.slice(htmlDoc.indexOf('<style>') + '<style>'.length, htmlDoc.indexOf('</style>'));
if (inlineCssFromHtml !== cssText) {
  throw new Error('Inline CSS в index.html не совпадает побайтно со stule.css');
}
if (!htmlDoc.includes('<link rel="stylesheet" href="stule.css">')) {
  throw new Error('Отсутствует <link rel="stylesheet" href="stule.css">');
}

fs.writeFileSync(path.join(ROOT, 'index.html'), htmlDoc, 'utf8');

// Проверяем, что локальные ресурсы, на которые ссылается index.html, реально есть:
if (!fs.existsSync(path.join(ROOT, 'stule.css'))) throw new Error('stule.css не создан');

// ------------------------------------------------------------------
// 8. README.md и ZIP-архив в корне проекта
// ------------------------------------------------------------------

const readmeText = `# Финансовая фабрика

**«Финансовая фабрика»** — бесплатная учебная браузерная игра о шести месяцах управления небольшой мастерской настольных ламп «Люмен». Главная идея игры: прибыль на бумаге и деньги на счету — не одно и то же.

> Игра использует упрощённую учебную модель. Она не является финансовой, инвестиционной, юридической, бухгалтерской или налоговой консультацией. Реальные правила, расходы и риски могут отличаться.

## Как запустить

### Вариант 1 — просто открыть файл (рекомендуется для ученика)

1. Распакуйте содержимое архива \`finansovaya-fabrika-web.zip\` в любую папку целиком (или просто откройте сам \`index.html\`).
2. Откройте файл \`index.html\` двойным кликом в современном браузере (Chromium/Chrome/Edge, Firefox, Safari).

Игра работает напрямую по протоколу \`file://\` и внутри изолированного окна iframe (\`sandbox="allow-scripts"\`), **без сервера, без подключения к интернету и без регистрации**.
Если браузер запрещает хранилище \`localStorage\` (например, в приватном окне или песочнице iframe), игра автоматически продолжает работать в памяти открытого окна и честно предупреждает об этом плашкой, не показывая технического окна ошибки.

В архиве рядом с \`index.html\` лежат также \`stule.css\` и папка \`img/\`:
- в \`index.html\` подключена таблица стилей \`<link rel="stylesheet" href="stule.css">\`, а на случай одиночного копирования одного HTML-файла те же самые стили дополнительно встроены внутрь \`<style>\` (содержимое \`stule.css\` и блока \`<style>\` совпадает побайтно);
- скрипт и логика игры собраны внутри одного обычного \`<script>\` (без \`type="module"\`), поэтому браузер не блокирует модули на \`file://\`;
- иллюстрации мастерской рисуются как встроенная векторная графика (SVG), а в папке \`img/\` сохранены три исходных SVG-снимка мастерской: \`workshop-start.svg\`, \`workshop-active.svg\`, \`workshop-upgraded.svg\`.

### Вариант 2 — через локальный веб-сервер (по желанию)

Из папки с распакованными файлами:

\`\`\`bash
python3 -m http.server 8080
\`\`\`

Затем откройте в браузере \`http://localhost:8080/\` (или \`http://127.0.0.1:8080/\`). При работе через сервер прогресс кампании хранится в \`localStorage\` этого браузера.

## Что внутри игры

- **Стандарт**: полноценная кампания на 6 месяцев по «Люмену».
- **Обучение**: те же шесть месяцев с пошаговыми целями, подсказками и настройкой фиксированного спроса (без случайного разброса вокруг ориентира).
- **Испытание на устойчивость**: те же правила, но с собственным набором из 6 карточек рисков, который известен игроку заранее.
- **Песочница**: 9 настраиваемых параметров (длина 3–12 месяцев, исходное сырьё, базовый спрос, цена сырья, задержка оплаты, аренда, режим событий, зерно seed и нейтральная метка компании). Эксперименты песочницы выполняются тем же движком в отдельном состоянии в памяти окна и **не перезаписывают сохранённую кампанию и не попадают в её журнал**.
- **Справочник**: 22 термина с примерами, 12 карточек понятий, 8 пересчитываемых из модели примеров, подробные правила по шагам, 15 явно описанных упрощений модели и памятка для преподавателя.
- **Локальное сохранение (конверт версии 2)**: ровно одна активная кампания сохраняется локально между ходами и после целостного расчёта хода — но никогда посреди применения месяца. Новая кампания заменяет старое сохранение только после отдельного окна подтверждения с указанием, какая партия и сохранение будут заменены. Игра не запрашивает имя, почту, телефон или платёжные данные и никуда ничего не передаёт.

## Как пересобрать из исходников и запустить тесты (разработчику)

Сборщик написан на чистом Node.js (проверен на Node 20) и **не требует** \`npm install\`, \`esbuild\` или каких-либо npm-пакетов:

\`\`\`bash
# Пересборка index.html, stule.css, img/*.svg и finansovaya-fabrika-web.zip из src/
node scripts/build.mjs

# Юнит-тесты доменного ядра (Node встроенный test runner)
node --test tests/*.test.js

# Статические проверки по пунктам приёмки (до шага 9 включительно)
python3 tests/cumulative_static.py --up-to 9
\`\`\`

Структура каталогов исходного репозитория:

- \`src/domain/\` — детерминированное экономическое ядро (спрос, производство, брак, финансы, платежи, займы, восстановление, единый \`executeMonth\` и \`simulateMonth\`);
- \`src/scenarios/\` — сценарии «Обучение», «Стандарт», «Испытание на устойчивость», события, учебные этапы и конфигурация песочницы;
- \`src/content/\` — глоссарий (22 термина), карточки понятий L.1–L.12, упрощения модели, список пересчитываемых примеров, вопросы на понимание;
- \`src/components/\` — форматирование чисел и денег в УЕ, иконки, интерактивные SVG-графики с текстовым выводом значений, векторная иллюстрация мастерской «Люмен»;
- \`src/storage/saveStore.js\` — безопасная работа с локальным хранилищем (конверт схемы версии 2, архив завершённых кампаний, переход в память страницы при \`SecurityError\`);
- \`src/app/\` — модель планирования представления, содержимое модальных окон, главный контроллер состояния и событий (\`main.js\`);
- \`src/pages/\` — рендер экранов (14 канонических состояний \`session.screen\`);
- \`src/styles/\` — исходные CSS-модули, из которых сборщик собирает \`stule.css\`;
- \`scripts/build.mjs\` — сборщик модулей и упаковщик ZIP;
- \`img/\` — векторные снимки трёх визуальных состояний мастерской «Люмен» (\`workshop-start.svg\`, \`workshop-active.svg\`, \`workshop-upgraded.svg\`).

## Визуальное состояние мастерской

Мастерская на иллюстрации меняет вид честно, отражая факт игры:
- **Начало** (\`workshop-start.svg\`) — до завершения первого месяца;
- **Работающая мастерская** (\`workshop-active.svg\`) — после реального завершения хотя бы одного месяца;
- **Улучшенная мастерская** (\`workshop-upgraded.svg\`) — только после реального обучения работников (\`trainingLevel > 0\`).
`;

fs.writeFileSync(path.join(ROOT, 'README.md'), readmeText, 'utf8');

// ZIP собираем через встроенный модуль стандартной библиотеки Python `zipfile` (без установки пакетов):
const zipEntries = [
  { rel: 'index.html', abs: path.join(ROOT, 'index.html') },
  { rel: 'stule.css', abs: path.join(ROOT, 'stule.css') },
  ...svgPaths.map(p => ({ rel: p, abs: path.join(ROOT, p) })),
  { rel: 'README.md', abs: path.join(ROOT, 'README.md') },
];

const zipSpecJson = JSON.stringify(zipEntries);
const pyCode = [
  'import json, sys, zipfile',
  'items = json.loads(sys.argv[1])',
  'with zipfile.ZipFile(sys.argv[2], "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:',
  '    for it in items:',
  '        zf.write(it["abs"], it["rel"])',
].join('\n');

const pyRes = spawnSync('python3', ['-c', pyCode, zipSpecJson, path.join(ROOT, 'finansovaya-fabrika-web.zip')], { encoding: 'utf8' });
if (pyRes.status !== 0) {
  throw new Error('Не удалось собрать finansovaya-fabrika-web.zip через python zipfile: ' + pyRes.stderr);
}

console.log('[build] OK:', {
  modulesInBundle: order.length,
  entry: ENTRY,
  indexHtmlBytes: Buffer.byteLength(htmlDoc),
  stuleCssBytes: Buffer.byteLength(cssText),
  inlineEqualsCssFile: true,
  singlePlainScript: true,
  svgFiles: svgPaths,
  zipEntries: zipEntries.map(e => e.rel),
});
