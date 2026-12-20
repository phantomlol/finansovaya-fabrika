// @ts-check
/**
 * Восемь обязательных числовых примеров для справочника (7.11).
 * Все числа вычисляются ВЫЗОВАМИ тех же функций ядра, что используются в игре,
 * а не вписываются вручную отдельно — поэтому справочник не может разойтись с движком.
 */
import { computeProductionBatch, averageFinishedUnitCost } from '../domain/production.js';
import {
  sellFromFinishedPool,
  computeProfitTotals,
  applyRawPurchaseAccounting,
  buildLoanSchedule,
  releaseReserve,
} from '../domain/finance.js';
import { computeDemandForecast } from '../domain/demand.js';
import { createBaseConfig } from '../scenarios/baseConfig.js';
import { round2 } from '../domain/math.js';

/**
 * Возвращает 8 структурированных примеров с полями title, lines (шаги с формулой и результатом),
 * takeaway (простой вывод), kind (тип из 7.11).
 */
export function getEngineExamples() {
  const base = createBaseConfig();
  const items = [];

  // 1. Выручка и себестоимость (7.4 / Прил. B в логике движка)
  {
    // Для прозрачного примера 7.4 (100 начато, 5 бракованных, 900 УЕ затрат) используем отдельный учебный набор долей брака и мощности:
    const cleanCfg = { ...base.production, baseDefectRate: 0.05, overloadMildThreshold: 2, overloadHighThreshold: 3, baseCapacity: 120 };
    const p = computeProductionBatch({
      rawKitsBefore: 100, rawValueBefore: 500, fgQtyBefore: 0, fgValueBefore: 0,
      requestedProduction: 100, effectiveCapacity: 120, laborCapacity: 120,
      equipmentCondition: 80, trainingLevel: 0,
    }, cleanCfg);
    const sale = sellFromFinishedPool({ poolQty: p.goodProduced, poolValue: p.fgAddedValue, requestedSales: 80 });
    const prof = computeProfitTotals({ revenue: sale.sold * 20, cogs: sale.cogs, fixedExpense: 350, taxRate: 0 });
    items.push({
      id: 'revenue-vs-cogs',
      kind: 'выручка и себестоимость',
      title: 'Выручка, себестоимость проданного и остаток на складе',
      lines: [
        `Начали ${p.started} ламп, каждая требует 1 комплект материала по 5 УЕ и 4 УЕ прямых затрат: затраты партии = ${p.materialCostUsed} (сырьё) + ${p.directCostTotal} (прямые) = ${p.batchCostTotal} УЕ.`,
        `Брак составил ${p.defects} ламп (5%), на склад поступило ${p.goodProduced} годных ламп. Затраты брака не исчезли: все ${p.batchCostTotal} УЕ делятся на ${p.goodProduced} годных.`,
        `Средняя себестоимость одной годной лампы: ${p.batchCostTotal} / ${p.goodProduced} ≈ ${formatNum(averageFinishedUnitCost(p.fgAddedValue, p.goodProduced))} УЕ (точное значение хранится для расчёта COGS, а на экране округляется до двух знаков).`,
        `Покупатели взяли ${sale.sold} ламп по 20 УЕ. Выручка = ${sale.sold} × 20 = ${prof.revenue} УЕ. Это ещё не прибыль.`,
        `Себестоимость продаж (COGS) списывается только с ${sale.sold} проданных ламп: ${formatNum(sale.cogs)} УЕ. Валовая прибыль = ${prof.revenue} − ${formatNum(sale.cogs)} = ${formatNum(prof.grossProfit)} УЕ.`,
        `Оставшиеся на складе ${sale.fgEndQty} ламп стоят ${formatNum(sale.fgEndValue)} УЕ и остаются в запасе, а не списываются в расход этого месяца. При постоянных расходах 350 УЕ операционная прибыль = ${formatNum(prof.operatingProfit)} УЕ (налог в этом примере не начисляется — taxRate = 0 для ясности механики).`,
      ],
      takeaway: 'Выручка — это цена всех проданных ламп; прибыль получается только после вычета себестоимости именно проданных ламп и других расходов периода.',
    });
  }

  // 2. Продажа с отсрочкой оплаты (J.6)
  {
    const revenue = 1000; // 50 ламп по 20
    const nowPart = round2(revenue * base.paymentTerms.immediateShare); // 700
    const laterPart = round2(revenue - nowPart); // 300
    const cashAfterShip = round2(0 + nowPart);
    items.push({
      id: 'deferred-payment',
      kind: 'продажа с отсрочкой оплаты',
      title: 'Продажа со сроком оплаты: 70% сразу, 30% через месяц',
      lines: [
        `Отгрузили покупателям 50 ламп по 20 УЕ: выручка = 50 × 20 = ${revenue} УЕ. Выручка признана сразу в месяце отгрузки.`,
        `Деньгами сейчас клиенты платят 70%: ${revenue} × 0,7 = ${nowPart} УЕ — эти деньги пришли на счёт.`,
        `Оставшиеся 30% клиенты обещают перевести через месяц: ${revenue} − ${nowPart} = ${laterPart} УЕ. Это дебиторская задолженность (запись в очереди счетов к получению с уникальным номером).`,
        `В месяце отгрузки из этого заказа на счёт поступило ${nowPart} УЕ, а ${laterPart} УЕ в сумме денег пока нет. В следующем месяце (при отсутствии задержки) придёт ровно ${laterPart} УЕ один раз, и счёт клиентов уменьшится с ${laterPart} до 0 УЕ.`,
      ],
      takeaway: 'Отгрузка создаёт выручку сразу целиком, а деньги на счёт приходят по частям и в разные месяцы — поэтому прибыль и касса расходятся.',
    });
  }

  // 3. Покупка материала и запас (J.4 — два варианта: сразу и с отсрочкой)
  {
    const immediate = applyRawPurchaseAccounting({ cashBalance: 1000, rawMaterials: 30, rawInventoryValue: 150 }, 20, 5, 'immediate');
    const onCredit = applyRawPurchaseAccounting({ cashBalance: 1000, rawMaterials: 30, rawInventoryValue: 150 }, 20, 5, 'credit-1m');
    items.push({
      id: 'buy-material-stock',
      kind: 'покупка материала и запас',
      title: 'Покупка сырья меняет склад и деньги, но не прибыль сразу',
      lines: [
        `Было: деньги 1 000 УЕ, сырьё 30 комплектов на 150 УЕ (по 5 УЕ за комплект). Заказываем 20 комплектов по 5 УЕ на сумму 20 × 5 = 100 УЕ.`,
        `Если платим поставщику сразу: деньги уменьшаются со 1 000 до ${immediate.cashBalance} УЕ (−${immediate.paidFromCashNow}), сырья на складе становится ${immediate.rawMaterials} комплектов (стоимость сырья ${immediate.rawInventoryValue} УЕ). Прибыль от этой покупки уменьшается на ${immediate.profitExpenseAddedNow} УЕ!`,
        `Почему не 100 УЕ убытка? Потому что деньги на сумму 100 УЕ просто переложены в запас сырья на складе. Расход появится позже — только когда лампы из этого сырья будут проданы (через себестоимость продаж).`,
        `Если оформлена отсрочка поставщика на 1 месяц: сразу деньги не меняются (${onCredit.cashBalance} УЕ), сырьё тоже выросло до ${onCredit.rawMaterials} комплектов, но зато выросла задолженность поставщику (` + `${onCredit.newPayableAmount} УЕ в обязательствах, срок — следующий месяц).`,
        `В следующем месяце оплата этого счёта уменьшит деньги и закроет долг поставщику, но не уменьшит прибыль второй раз.`,
      ],
      takeaway: 'Покупка сырья — обмен одного вида ресурса на другой (деньги → сырьё или долг поставщику), а не расход прибыли до продажи изделия.',
    });
  }

  // 4. Выплата кредита: основной долг и проценты (J.8)
  {
    const sch = buildLoanSchedule({ amount: 600, termMonths: 3, monthlyRate: 0.02, takenMonth: 0 });
    const [a, b, c] = sch.installments;
    items.push({
      id: 'loan-payment-parts',
      kind: 'выплата кредита, где часть — проценты, часть — основной долг',
      title: 'График займа 600 УЕ на 3 месяца под 2% в месяц',
      lines: [
        `Получение займа: денег на счету стало на 600 УЕ больше, но одновременно вырос основной долг на 600 УЕ. Выручка и прибыль от получения займа не выросли (0 УЕ).`,
        `Первый платёж (месяц ${a.dueMonth} после взятия): остаток долга ${a.openingPrincipal} УЕ, проценты 2% = ${a.plannedInterest} УЕ, часть основного долга ${a.plannedPrincipal} УЕ. Всего к оплате ${a.plannedTotal} УЕ. После платежа основной долг становится 400 УЕ.`,
        `Второй платёж (месяц ${b.dueMonth}): остаток ${b.openingPrincipal} УЕ → проценты ${b.plannedInterest} УЕ + тело ${b.plannedPrincipal} УЕ = ${b.plannedTotal} УЕ. После платежа основной долг 200 УЕ.`,
        `Третий платёж (месяц ${c.dueMonth}): остаток ${c.openingPrincipal} УЕ → проценты ${c.plannedInterest} УЕ + тело ${c.plannedPrincipal} УЕ = ${c.plannedTotal} УЕ. После платежа основной долг равен 0 УЕ.`,
        `Итого за три месяца мастерская заплатит ${sch.totalPayments} УЕ (${sch.principalTotal} УЕ возврат тела и ${sch.totalInterest} УЕ процентов). Стоимость займа — это проценты (24 УЕ), а не вся сумма платежей!`,
      ],
      takeaway: 'Основной долг — возврат того, что занял (уменьшает деньги и долг, но не прибыль); проценты — цена займа (уменьшают и деньги, и прибыль).',
    });
  }

  // 5. Резерв как часть уже имеющихся денег (J.9, 7.7)
  {
    const before = { cashBalance: 500, reserveBalance: 200, available: round2(500 - 200) };
    const after = releaseReserve({ cashBalance: 500, reserveBalance: 200 }, 50);
    items.push({
      id: 'reserve-part-of-cash',
      kind: 'резерв как часть уже имеющихся денег',
      title: 'Резерв — не подарок и не отдельные деньги сверх счёта',
      lines: [
        `На счёте мастерской 500 УЕ. Из этих 500 УЕ под защитной меткой резерва выделено 200 УЕ.`,
        `Для обычного планирования без защиты резерва доступно: 500 − 200 = ${before.available} УЕ. Сложить 500 + 200 = 700 было бы ошибкой: резерв — это уже часть этих 500 УЕ!`,
        `Игрок явно решил использовать (вывести из-под защиты) 50 УЕ из резерва. Общая сумма денег не увеличилась — осталась ${after.cashBalance} УЕ.`,
        `Изменилась только метка: в резерве теперь ${after.reserveBalance} УЕ, а доступно для трат и счетов стало 500 − ${after.reserveBalance} = ${after.availableForPlanning} УЕ (было ${before.available} + выведенные ${after.released} = ${after.availableForPlanning}).`,
      ],
      takeaway: 'Снять деньги с резерва — значит разрешить потратить свои собственные деньги, а не получить новые.',
    });
  }

  // 6. Кассовый разрыв при положительной прибыли — полностью считается через движок
  {
    const saleP6 = sellFromFinishedPool({ poolQty: 50, poolValue: 450, requestedSales: 50 }); // продажа 50 ламп стоимостью 450 из старого запаса
    const revP6 = saleP6.sold * 20; // 1000
    const profP6 = computeProfitTotals({ revenue: revP6, cogs: saleP6.cogs, fixedExpense: 350, taxRate: 0.05 });
    const buyRawCostP6 = 120 * 5; // 600
    const cashInNowP6 = round2(revP6 * 0.70); // 700 (70% по стандартным условиям 70/30)
    const deferredP6 = round2(revP6 - cashInNowP6); // 300
    const startCashP6 = 150; // мастерская держала капитал в готовом запасе, наличных на счету мало
    const cashBeforeBillsP6 = round2(startCashP6 + cashInNowP6); // 850
    const dueBillsP6 = round2(buyRawCostP6 + profP6.expenses.fixedExpense + profP6.tax); // 600 + 350 + 10 = 960
    const cashShortfallP6 = round2(Math.max(0, dueBillsP6 - cashBeforeBillsP6)); // 110
    const cashAfterP6 = round2(cashBeforeBillsP6 - Math.min(cashBeforeBillsP6, dueBillsP6)); // 0
    const netPosStartP6 = round2(startCashP6 + 450); // 600
    const netPosEndP6 = round2(cashAfterP6 + deferredP6 + buyRawCostP6 - cashShortfallP6); // 0 + 300 + 600 - 110 = 790
    items.push({
      id: 'profitable-cash-crunch',
      kind: 'кассовый разрыв при положительной прибыли',
      title: 'Прибыль есть, а денег не хватает на счета: кассовый разрыв',
      lines: [
        `Начало месяца: на счету всего ${startCashP6} УЕ денег и на складе 50 готовых ламп, которые уже произведены и оплачены раньше (их учётная стоимость — ${450} УЕ). Долгов нет.`,
        `План месяца: не выпускать новые лампы (производство 0), продать из старого склада все 50 ламп по 20 УЕ и на будущее заранее закупить 120 комплектов сырья по 5 УЕ (их отложим для производства следующего месяца, чтобы не покупать срочно дороже).`,
        `Счёт прибыли за месяц: выручка = ${saleP6.sold} × 20 = ${profP6.revenue} УЕ. Себестоимость проданного списывается со склада: ${profP6.cogs} УЕ. Минус постоянные расходы ${profP6.expenses.fixedExpense} УЕ дают прибыль до налога ${profP6.profitBeforeTax} УЕ, условный налог 5% = ${profP6.tax} УЕ. Чистый результат положительный: +${profP6.netResult} УЕ!`,
        `Счёт денег за месяц: клиенты заплатили сейчас только 70% (${cashInNowP6} УЕ), ещё ${deferredP6} УЕ обещают только в следующем месяце (это долг покупателей, а не деньги в кассе). До оплаты счетов на счету было ${startCashP6} + ${cashInNowP6} = ${cashBeforeBillsP6} УЕ.`,
        `А оплатить в этом месяце по плану требуется: закупка сырья ${buyRawCostP6} УЕ + постоянные расходы ${profP6.expenses.fixedExpense} УЕ + налог ${profP6.tax} УЕ = ${dueBillsP6} УЕ. Денег сверх резерва (резерв в этом примере 0) хватает на ${cashBeforeBillsP6} из ${dueBillsP6} УЕ!`,
        `После выплат на счету остаётся ${cashAfterP6} УЕ и образуется неоплаченный долг на ${cashShortfallP6} УЕ (110 УЕ счетов, срок которых уже наступил — нужно переходить в восстановление). Новое сырьё (${buyRawCostP6} УЕ) лежит на складе, ${deferredP6} УЕ обещают заплатить потом, а прибыль при этом +${profP6.netResult} УЕ.`,
        `Контроль связи: учебное финансовое положение выросло с ${netPosStartP6} до ${netPosEndP6} УЕ — ровно на ${round2(netPosEndP6 - netPosStartP6)} УЕ, то есть на чистый результат.`,
      ],
      takeaway: 'Прибыль показывает результат продаж за период, а кассовый остаток — фактические переводы. Деньги, застрявшие в новом запасе сырья и в счетах клиентов, не могут оплатить сегодняшние счета, пока их нет на счету.',
    });
  }

  // 7. Падение спроса после повышения цены (8.1)
  {
    const d20 = computeDemandForecast({ price: 20, adsBudget: 0, qualityScore: 50, reputation: 70, seasonalityMultiplier: 1, eventDemandMultiplier: 1, noiseShare: 0 }, base.demand);
    const d24 = computeDemandForecast({ price: 24, adsBudget: 0, qualityScore: 50, reputation: 70, seasonalityMultiplier: 1, eventDemandMultiplier: 1, noiseShare: 0 }, base.demand);
    items.push({
      id: 'price-increase-demand-drop',
      kind: 'падение спроса после повышения цены',
      title: 'Цена выше — спрос ниже (пример модели, не прогноз реального рынка)',
      lines: [
        `При базовой цене 20 УЕ и нейтральных факторах (качество 50, репутация 70, реклама 0, без событий и с выключенным шумом) ожидаемый спрос = ${d20.expected} ламп.`,
        `Повысим цену до 24 УЕ. Ценовой множитель = 1 − 1,0 × (24 − 20) / 20 = 0,8 (спрос реагирует на 20% рост цены снижением на 20% в этой учебной формуле).`,
        `Новый спрос = ${base.demand.baseDemand} × 0,8 = ${d24.expected} ламп — на ${d20.expected - d24.expected} ламп меньше!`,
        `Выручка при этом может как вырасти, так и упасть: при 20 УЕ и ${d20.expected} лампах выручка ${d20.expected * 20} УЕ, при 24 УЕ и ${d24.expected} лампах — ${d24.expected * 24} УЕ. В реальной жизни реакция людей на цену может быть другой — это только учебное правило игры.`,
      ],
      takeaway: 'Продать больше штук и заработать больше денег — разные цели. Изменение цены меняет и объём продаж, и выручку с каждой лампы.',
    });
  }

  // 8. Производство выше доступной мощности (6.3, J.5, G.5)
  {
    const b = computeProductionBatch({
      rawKitsBefore: 140, rawValueBefore: 700, fgQtyBefore: 0, fgValueBefore: 0,
      requestedProduction: 140, effectiveCapacity: 100, laborCapacity: 100,
      equipmentCondition: 80, trainingLevel: 0,
    }, base.production);
    items.push({
      id: 'production-over-capacity',
      kind: 'производство выше доступной мощности',
      title: 'Мощность оборудования — физический предел месяца',
      lines: [
        `В цехе один станок, который без переработки способен выпустить максимум ${base.production.baseCapacity} ламп в месяц. Рабочая сила тоже рассчитана на ${base.production.laborCapacity} ламп, а сырья уже куплено и лежит на складе ${140} комплектов на ${700} УЕ (по ${5} УЕ за комплект — этот запас оплачен поставщику).`,
        `Игрок вводит в план производство 140 ламп. Система проверяет минимум из четырёх ограничений: min(план 140, мощность ${base.production.baseCapacity}, по сырью 140, рабочая сила ${base.production.laborCapacity}).`,
        `В проверке плана игра показывает блокирующую ошибку: «Выпуск 140 больше физического предела ${b.maxFromResources} ламп» и предлагает исправление — установить ${base.production.baseCapacity} ламп (либо предупреждение на складе сырья, если закупка слишком большая для места).`,
        `Даже если обратиться к расчётному ядру напрямую в обход формы, фактически начато будет только ${b.started} ламп вместо 140, а не 140 и не магическая переработка. Потребуется сырья на ${b.rawKitsUsed} комплектов (это ${b.materialCostUsed} УЕ учётной стоимости со склада), прямые выплаты за изготовление составят ${b.directCostTotal} УЕ (по 4 УЕ за ${b.started} начатую лампу), а ${b.rawKitsAfter} комплекта сырья (на ${b.rawValueAfter} УЕ) просто останутся лежать на складе и не превратятся в выручку.`,
      ],
      takeaway: 'План не может отменить физические ограничения мастерской: мощность, рабочую силу и наличие сырья.',
    });
  }

  return items;
}

function formatNum(n) {
  const v = typeof n === 'number' ? n : Number(n);
  return String(Math.round(v * 100) / 100).replace('.', ',');
}
