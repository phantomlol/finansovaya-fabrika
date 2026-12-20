// @ts-check
/**
 * Базовая конфигурация сценария по Приложению A и разделу 6.2.
 * Это учебные параметры, а не рыночные данные. Каждый режим берёт глубокую копию
 * и меняет только явно объявленные на карточке сценария параметры.
 */

export function createBaseConfig() {
  return {
    currency: 'УЕ',
    product: {
      workshopName: 'Мастерская «Люмен»',
      itemName: 'Настольная лампа «Люмен»',
      itemShort: 'Лампа «Люмен»',
      unitOne: 'лампа',
      unitFew: 'лампы',
      unitMany: 'ламп',
      rawUnitOne: 'комплект',
      rawUnitFew: 'комплекта',
      rawUnitMany: 'комплектов',
    },
    material: {
      basePrice: 5,          // УЕ за комплект сырья для новых закупок (меняется только событиями)
      materialPerLamp: 1,    // комплектов сырья на одну начатую лампу
      supplierName: 'Материал+', // вымышленный условный поставщик
    },
    production: {
      baseCapacity: 100,     // шт./месяц
      laborCapacity: 100,    // шт./месяц (условная смена рабочей силы)
      directCostPerStarted: 4, // УЕ прямых выплат на каждую начатую лампу
      baseDefectRate: 0.04,  // 4% базового брака
      minDefectRate: 0,      // нижний предел доли брака (0%)
      maxDefectRate: 0.30,   // верхний предел доли брака (30% — 6.4)
      overloadMildThreshold: 0.75,
      overloadHighThreshold: 0.90,
      overloadMildAdd: 0.01,  // +1 п.п.
      overloadHighAdd: 0.03,  // +3 п.п.
      wearThreshold: 70,      // состояние оборудования ниже 70 начинает повышать брак
      wearPerPoint: 0.002,    // +0,2 п.п. брака за каждый балл состояния ниже 70
      equipmentWearPerMonth: 4, // баллов износа в конце месяца
      maintenanceCost: 80,    // УЕ (6.6)
      maintenanceConditionGain: 15, // +15 баллов состояния до производства
      maintenanceDefectReduction: 0.02, // -2 п.п. брака текущей партии
      trainingCost: 100,      // УЕ (6.6)
      trainingDefectReduction: 0.02, // -2 п.п. брака со следующего месяца за 1 завершённый курс
      maxTrainingDefectReduction: 0.08, // потолок суммарного эффекта обучений (8 п.п.)
      productionTimeMonths: 0, // срок меньше месяца: НЗП опущено по 6.5
      wipModeled: false,
      baseUnitCostBeforeDefect: 9, // 5 УЕ материала + 4 УЕ прямых = 9 УЕ (Прил. A)
    },
    warehouse: {
      rawCapacity: 400, // комплектов сырья максимум на складе
    },
    economy: {
      fixedCostMonthly: 350, // аренда и базовые фиксированные расходы, УЕ/месяц (Прил. A)
      taxRate: 0.05,         // учебный условный налог 5% от положительной прибыли до налога
      taxPaidImmediately: true,
      initialOwnerCapital: 2800, // деньги 2400 + сырьё 400 = 2800 (Прил. A)
    },
    start: {
      cashBalance: 2400,       // УЕ (включает 300 УЕ резервной метки)
      reserveBalance: 300,     // УЕ (часть денег!)
      rawMaterials: 80,        // комплектов
      rawInventoryValue: 400,  // УЕ (80 × 5)
      finishedGoods: 0,        // ламп
      finishedInventoryValue: 0, // УЕ
      qualityScore: 50,        // 0..100
      equipmentCondition: 80,  // 0..100
      reputation: 70,          // 0..100 («Репутация и доверие клиентов»)
      materialPriceCurrent: 5, // УЕ за комплект текущего месяца
    },
    demand: {
      baseDemand: 75,          // базовый спрос шт./месяц (Прил. A)
      basePrice: 20,           // базовая цена продажи 20 УЕ/лампа (Прил. A)
      elasticity: 1.0,         // эластичность в формуле 8.1
      minPriceMult: 0.55,
      maxPriceMult: 1.45,
      minQualityMult: 0.75,
      maxQualityMult: 1.25,
      adBaseBudget: 100,       // базовый бюджет для масштаба рекламы в формуле 8.1
      adCoefficient: 0.12,     // коэффициент логарифмического эффекта рекламы
      maxAdBoost: 0.25,        // потолок +25% к множителю рекламы
      reputationBase: 70,      // 70 баллов репутации = множитель 1,0
      minReputationMult: 0.8,
      maxReputationMult: 1.2,
      maxDemandCap: 500,       // верхняя сценарная обрезка спроса (шт.)
      noiseShare: 0.05,        // ±5% в обучении по умолчанию (3.4, G.6)
    },
    paymentTerms: {
      immediateShare: 0.70,    // 70% при отгрузке (Прил. A)
      deferMonths: 1,          // 30% через 1 месяц (Прил. A)
      supplierTerms: 'immediate', // 'immediate' или 'credit-1m'
      rawCreditExtraPercent: 0,   // дополнительная стоимость отсрочки поставщика по умолчанию 0%
    },
    recovery: {
      urgentSalePriceFactor: 0.85, // срочная продажа остатка ГП — 85% базовой цены лампы 20 УЕ = 17 УЕ (SPEC п. 5)
      deferralFeePercent: 2,       // плата за перенос бизнес-счетов на 1 месяц — 2% от суммы (будущий счёт на M+1)
      reputationPenalty: 3,        // штраф репутации за вариант «Продолжить с оставшимися обязательствами»
    },
    loan: {
      enabled: true,
      amount: 600,             // УЕ
      termMonths: 3,           // месяцев
      monthlyRate: 0.02,       // 2% в месяц на остаток основного долга по графику
    },
    tools: {
      maintenanceFromMonth: 4, // месяц 4 в обучении (F.5, 4.3)
      trainingFromMonth: 5,    // месяц 5 в обучении (4.3 пятый месяц — качество и улучшение)
      loanFromMonth: 5,        // месяц 5 в обучении (F.6); в месяце 4 график можно посмотреть без займа
      loanPreviewFromMonth: 4, // с 4-го месяца обучения доступен просмотр графика будущего кредита
    },
    limits: {
      maxPrice: 200,           // верхняя техническая граница цены за лампу, УЕ (>0 обязательно)
      maxDesiredReserve: 10000,// технический максимум поля желаемого резерва, УЕ (>=0)
      maxAdsBudget: 5000,      // верхний лимит поля рекламы (подписан игроку)
      maxProductionInput: 1000, // технический предел числа в поле плана выпуска (физический предел мощности ниже)
      maxPurchaseInput: 2000,   // технический предел числа в поле закупки сырья (предел склада ниже)
    },
    concentration: {
      singleSupplierLabel: 'Материал+',
      biggestCustomerName: 'Студия «Свет»',
      biggestCustomerShareOfDeferred: 300, // размер отдельного счёта пачки в УЕ для F.4 / J.7
      invoiceChunkLimit: 300,  // отсроченные счета создаются пачками не более 300 УЕ
    },
  };
}
