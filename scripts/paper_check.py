#!/usr/bin/env python3
"""Независимый предстартовый расчёт U на Decimal (до JS-кода игры).
Правила: Прил. A, 6.2–6.6, 7.3–7.8, 8.1, G.3 (round half up, деньги до 0,01 УЕ), G.5 (брак = round), 7.7 (резерв)."""
from decimal import Decimal, ROUND_HALF_UP, ROUND_FLOOR, ROUND_CEILING, getcontext
from math import log
import json

getcontext().prec = 40
D = Decimal

def r2(x):
    return D(x).quantize(D('0.01'), rounding=ROUND_HALF_UP)

def rint(x):
    # Math.round для неотрицательных = половины вверх
    return int(D(x).to_integral_value(rounding=ROUND_HALF_UP))

def clamp(lo, hi, x):
    return max(lo, min(hi, x))

BASE = dict(
    cash=D('2400'), reserve=D('300'), rawQty=80, rawValue=D('400'),
    fgQty=0, fgValue=D('0'), materialPrice=D('5'), materialPerLamp=1,
    directPerStarted=D('4'), baseCapacity=100, laborCapacity=100, rawCapacity=400,
    fixedCost=D('350'), basePrice=D('20'), baseDemand=75, baseDefect=D('0.04'),
    equip=D('80'), quality=D('50'), reputation=D('70'), trainingLevel=0,
    taxRate=D('0.05'), immediateShare=D('0.70'), deferMonths=1,
    elasticity=D('1.0'), adBase=D('100'), adCoef=D('0.12'),
    maintenanceCost=D('80'), maintenanceDefectReduction=D('0.02'), maintenanceCondGain=15,
    trainingCost=D('100'), trainingDefectReduction=D('0.02'), equipWear=4, wearThreshold=D('70'), wearPerPoint=D('0.002'),
    maxDemandCap=500, noise=D('0.05'), eventDemandMult=D('1.05'), seasonality=D('1.0'), eventDefectAdd=D('0'),
)

def forecast_demand(cfg, price, ads):
    price_mult = D(str(clamp(0.55, 1.45, 1.0 - float(cfg['elasticity']) * (float(price) - float(cfg['basePrice'])) / float(cfg['basePrice']))))
    qual_mult = D(str(clamp(0.75, 1.25, 0.75 + 0.5 * float(cfg['quality']) / 100.0)))
    # точный log(1 + ads/100) с Decimal.ln()
    ad_mult = D('1') + min(D('0.25'), ((D('1') + D(ads) / cfg['adBase']).ln()) * cfg['adCoef']) if ads > 0 else D('1')
    rep_mult = D(str(clamp(0.8, 1.2, float(cfg['reputation']) / 70.0)))
    raw_d = cfg['baseDemand'] * price_mult * qual_mult * ad_mult * rep_mult * cfg['seasonality'] * cfg['eventDemandMult']
    exp_d = int(clamp(0, cfg['maxDemandCap'], rint(raw_d)))
    lo = max(0, int((D(exp_d) * (D('1') - cfg['noise'])).to_integral_value(rounding=ROUND_FLOOR)))
    hi = min(cfg['maxDemandCap'], int((D(exp_d) * (D('1') + cfg['noise'])).to_integral_value(rounding=ROUND_CEILING)))
    return dict(priceMult=str(price_mult), qualMult=str(qual_mult), adMult=str(ad_mult.quantize(D('0.0001'))), repMult=str(rep_mult), rawDemand=str(raw_d.quantize(D('0.0001'))), expected=exp_d, range=[lo, hi])

def simulate(start, plan, cfg, demand_mode='central'):
    assert plan['price'] > 0 and plan['production'] >= 0 and plan['purchaseRaw'] >= 0
    cash = D(start['cash'])
    reserve = D(start['reserve'])
    raw_qty = start['rawQty']
    raw_val = D(start['rawValue'])
    fg_qty = start['fgQty']
    fg_val = D(start['fgValue'])
    # Закупка (без задержки поставки в этих трёх базовых тестах)
    buy_qty = plan['purchaseRaw']
    buy_cost = r2(D(buy_qty) * cfg['materialPrice'])
    raw_qty_after_buy = raw_qty + buy_qty
    assert raw_qty_after_buy <= cfg['rawCapacity'], 'склад сырья'
    raw_val_after_buy = r2(raw_val + buy_cost)

    # Производство
    mat_per = cfg['materialPerLamp']
    max_by_mat = raw_qty_after_buy // mat_per if mat_per > 0 else cfg['baseCapacity']
    started = min(plan['production'], cfg['baseCapacity'], max_by_mat, cfg['laborCapacity'])
    raw_used_qty = started * mat_per
    if raw_used_qty == 0:
        mat_cost_used = D('0')
    elif raw_used_qty == raw_qty_after_buy:
        mat_cost_used = raw_val_after_buy
    else:
        mat_cost_used = r2(D(raw_used_qty) * raw_val_after_buy / D(raw_qty_after_buy))
    raw_left_qty = raw_qty_after_buy - raw_used_qty
    raw_left_val = D('0') if raw_left_qty == 0 else r2(raw_val_after_buy - mat_cost_used)

    load_ratio = D(started) / D(cfg['baseCapacity'])
    load_add = D('0.03') if load_ratio > D('0.9') else (D('0.01') if load_ratio >= D('0.75') else D('0'))
    wear_add = (cfg['wearThreshold'] - cfg['equip']) * cfg['wearPerPoint'] if cfg['equip'] < cfg['wearThreshold'] else D('0')
    train_eff = min(D('0.08'), D(cfg['trainingLevel']) * cfg['trainingDefectReduction'])
    maint_eff = cfg['maintenanceDefectReduction'] if plan.get('maintenance', 0) > 0 else D('0')
    maint_cond = min(100, cfg['equip'] + (cfg['maintenanceCondGain'] if plan.get('maintenance', 0) > 0 else 0))
    defect_rate = clamp(D('0'), D('0.30'), cfg['baseDefect'] + load_add + wear_add + D(cfg['eventDefectAdd']) - train_eff - maint_eff)
    defects = min(started, rint(D(started) * defect_rate))
    good = started - defects
    direct_total = r2(D(started) * cfg['directPerStarted'])
    batch_cost = r2(mat_cost_used + direct_total)
    if started > 0 and good > 0:
        fg_added_val = batch_cost
        batch_loss_exp = D('0')
    else:
        fg_added_val = D('0')
        batch_loss_exp = batch_cost if started > 0 else D('0')

    d = forecast_demand(cfg, plan['price'], plan.get('ads', 0))
    demand = d['expected'] if demand_mode == 'central' else plan.get('forcedDemand', d['expected'])
    fg_avail_qty = fg_qty + good
    fg_pool_val = r2(fg_val + fg_added_val)
    sold = min(demand, fg_avail_qty)
    cogs = fg_pool_val if (sold > 0 and sold == fg_avail_qty) else (r2(D(sold) * fg_pool_val / D(fg_avail_qty)) if sold > 0 else D('0'))
    fg_end_qty = fg_avail_qty - sold
    fg_end_val = D('0') if fg_end_qty == 0 else r2(fg_pool_val - cogs)
    unmet = demand - sold

    price_dec = D(str(plan['price']))
    revenue = r2(D(sold) * price_dec)
    gross = r2(revenue - cogs)
    maint_exp = D(plan.get('maintenance', 0))
    train_exp = D(plan.get('training', 0))
    ads_exp = D(plan.get('ads', 0))
    fixed_exp = cfg['fixedCost']
    other_exp = D(plan.get('otherExpense', 0))
    opex = r2(fixed_exp + ads_exp + maint_exp + train_exp + batch_loss_exp + other_exp)
    op_profit = r2(gross - opex)
    interest = D(plan.get('interestAccrued', 0))
    profit_before_tax = r2(op_profit - interest)
    tax = r2(profit_before_tax * cfg['taxRate']) if profit_before_tax > 0 else D('0')
    net = r2(profit_before_tax - tax)

    now_cash_part = r2(revenue * cfg['immediateShare'])
    deferred_part = r2(revenue - now_cash_part)

    # Деньги до очереди платежей: начальные + старые счета клиентов + прямая оплата сейчас
    old_ar_collected = D(start.get('collectedPriorAR', 0))
    cash_before_queue = r2(cash + old_ar_collected + now_cash_part)
    desired_res = D(plan.get('desiredReserve', 0))
    protected = min(desired_res, cash_before_queue)
    avail_for_queue = r2(cash_before_queue - protected)
    obligations = [
        ('Сырьё (закупка месяца)', buy_cost),
        ('Постоянные расходы', fixed_exp),
        ('Прямые выплаты производства', direct_total),
        ('Проценты по займу', interest),
        ('Основной долг по займу', D(plan.get('principalDue', 0))),
        ('Обслуживание оборудования', maint_exp),
        ('Обучение работников', train_exp),
        ('Реклама', ads_exp),
        ('Условный налог (5%)', tax),
        ('Прочие расходы события', other_exp),
    ]
    paid_total = D('0')
    unpaid_items = []
    for name, amt in obligations:
        if amt <= 0:
            continue
        pay = min(amt, avail_for_queue - paid_total) if avail_for_queue > paid_total else D('0')
        pay = r2(pay)
        paid_total = r2(paid_total + pay)
        if r2(amt - pay) > 0:
            unpaid_items.append((name, r2(amt - pay)))
    cash_end = r2(cash_before_queue - paid_total)
    reserve_end = min(desired_res, cash_end)
    total_ap_end = sum((u[1] for u in unpaid_items), D('0'))
    principal_end = D(start.get('principal', 0)) + D(plan.get('loanTaken', 0)) - D(plan.get('principalPaid', 0))
    ar_end = D(start.get('ar', 0)) - old_ar_collected + deferred_part
    net_position_start = r2(start['cash'] + D(start.get('ar', 0)) + start['rawValue'] + start['fgValue'] - D(start.get('ap', 0)) - D(start.get('principal', 0)))
    net_position_end = r2(cash_end + ar_end + raw_left_val + fg_end_val - total_ap_end - principal_end)
    return dict(
        plan=plan, demand=d, started=started, defects=defects, good=good, loadPct=str((load_ratio*100).quantize(D('0.1'))),
        defectRatePct=str((defect_rate*100).quantize(D('0.01'))), matUsed=str(mat_cost_used), directTotal=str(direct_total),
        batchCost=str(batch_cost), avgGoodCost=str((batch_cost / D(good)).quantize(D('0.01')) if good else '—'),
        defectCostEmbedded=str(r2(batch_cost * D(defects) / D(started)) if started else '0'),
        sold=sold, unmet=unmet, fgEndQty=fg_end_qty, fgEndVal=str(fg_end_val),
        revenue=str(revenue), cogs=str(cogs), gross=str(gross), fixed=str(fixed_exp), opex=str(opex), opProfit=str(op_profit),
        interest=str(interest), pbt=str(profit_before_tax), tax=str(tax), net=str(net),
        cashInNow=str(r2(now_cash_part + old_ar_collected)), arNew=str(deferred_part), arEnd=str(ar_end),
        rawEndQty=raw_left_qty, rawEndVal=str(raw_left_val), buyCost=str(buy_cost),
        totalDue=str(sum((o[1] for o in obligations), D('0'))), paid=str(paid_total), unpaidItems=[(n, str(v)) for n, v in unpaid_items],
        cashEnd=str(cash_end), cashChange=str(r2(cash_end - cash)), reserveEnd=str(reserve_end), availEnd=str(r2(cash_end - reserve_end)),
        netPosStart=str(net_position_start), netPosEnd=str(net_position_end), balanceDiff=str(r2(net_position_end - net_position_start - net)),
        equipEnd=max(0, min(100, maint_cond - cfg['equipWear'])), maintExp=str(maint_exp), trainExp=str(train_exp), adsExp=str(ads_exp)
    )

if __name__ == '__main__':
    start = {k: BASE[k] for k in ('cash', 'reserve', 'rawQty', 'rawValue', 'fgQty', 'fgValue')}
    start.update({'ar': 0, 'ap': 0, 'principal': 0, 'collectedPriorAR': 0})
    plans = [
        ('Базовый план: цена 20, выпуск 80, закупка 40, реклама 0, резерв 300',
         dict(price=D('20'), production=80, purchaseRaw=40, ads=D('0'), maintenance=0, training=0, desiredReserve=D('300'))),
        ('Высокая цена и выпуск без закупки: цена 32, выпуск 80, закупка 0, реклама 0, резерв 300',
         dict(price=D('32'), production=80, purchaseRaw=0, ads=D('0'), maintenance=0, training=0, desiredReserve=D('300'))),
        ('Реклама, скидка и резерв 800: цена 18, выпуск 100, закупка 80, реклама 250, резерв 800',
         dict(price=D('18'), production=100, purchaseRaw=80, ads=D('250'), maintenance=0, training=0, desiredReserve=D('800'))),
    ]
    out = []
    for title, p in plans:
        r = simulate(start, p, BASE)
        r['title'] = title
        out.append(r)
        print('=' * 80)
        print(title)
        for k, v in r.items():
            if k not in ('title', 'plan'):
                print(f'  {k}: {v}')
        assert r['balanceDiff'] == '0.00', ('Баланс не сошёлся', r['balanceDiff'])
    with open('/home/user/docs/paper-sequences.json', 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2, default=str)
    print('ALL BALANCE CHECKS PASSED (3/3)')
