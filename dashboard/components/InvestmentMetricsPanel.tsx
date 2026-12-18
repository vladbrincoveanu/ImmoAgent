'use client';

import { eur, type Financing } from '@/lib/financing';
import { Facts } from './PropertyFacts';
import styles from './ListingDetail.module.css';
import React, { useMemo } from 'react';

interface InvestmentMetricsPanelProps {
  priceTotal: number | null | undefined;
  areaM2: number | null | undefined;
  bezirk: string | null | undefined;
  plan: Financing;
  monthlyRentOverride?: number;
}

const RENT_PER_M2: Record<string, number> = {
  '1010': 26, '1020': 20, '1030': 19, '1040': 19, '1050': 18, '1060': 18, '1070': 19,
  '1080': 19, '1090': 20, '1100': 16, '1110': 14, '1120': 15, '1130': 17, '1140': 15,
  '1150': 15, '1160': 15, '1170': 16, '1180': 17, '1190': 17, '1200': 16, '1210': 13,
  '1220': 13, '1230': 12,
};
const DEFAULT_RPM2 = 15;
const VACANCY_RATE = 0.08; // 8% Vienna avg
const MAINT_PCT_OF_REVENUE = 0.15;
const MGMT_PCT_OF_REVENUE = 0.07;
const INSURANCE_TAX_PCT_OF_REVENUE = 0.04;

export function InvestmentMetricsPanel({
  priceTotal,
  areaM2,
  bezirk,
  plan,
  monthlyRentOverride,
}: InvestmentMetricsPanelProps) {
  const metrics = useMemo(() => {
    if (!priceTotal || !areaM2) return null;
    const rpm2 = monthlyRentOverride && monthlyRentOverride > 0
      ? monthlyRentOverride / areaM2
      : (bezirk && RENT_PER_M2[bezirk]) || DEFAULT_RPM2;
    const monthlyRent = monthlyRentOverride && monthlyRentOverride > 0
      ? monthlyRentOverride
      : Math.round(areaM2 * rpm2);
    const annualRent = monthlyRent * 12;
    const vacancy = annualRent * VACANCY_RATE;
    const effectiveRent = annualRent - vacancy;
    const maintenance = effectiveRent * MAINT_PCT_OF_REVENUE;
    const management = effectiveRent * MGMT_PCT_OF_REVENUE;
    const insuranceTax = effectiveRent * INSURANCE_TAX_PCT_OF_REVENUE;
    const noi = effectiveRent - maintenance - management - insuranceTax;

    const cash = plan.cash_needed_eur;
    const annualDebtService = plan.monthly_payment_eur * 12;
    const cashFlow = noi - annualDebtService;
    const capRate = (noi / priceTotal) * 100;
    const cashOnCash = cash > 0 ? (cashFlow / cash) * 100 : null;
    const grossYield = (annualRent / priceTotal) * 100;
    const paybackYears = noi > 0 ? priceTotal / noi : Infinity;

    // Sensitivity table: -20% rent → -10% → baseline → +10% → +20%
    const sensitivities = [-20, -10, 0, 10, 20].map((pct) => {
      const adjRent = (annualRent * (1 + pct / 100)) * (1 - VACANCY_RATE);
      const adjNoi = adjRent - (adjRent * (MAINT_PCT_OF_REVENUE + MGMT_PCT_OF_REVENUE + INSURANCE_TAX_PCT_OF_REVENUE));
      const adjCash = adjNoi - annualDebtService;
      return { rentPct: pct, cashFlow: Math.round(adjCash), cashOnCash: cash > 0 ? ((adjCash / cash) * 100).toFixed(1) : null };
    });

    return {
      monthlyRent,
      annualRent,
      effectiveRent: Math.round(effectiveRent),
      noi: Math.round(noi),
      annualDebtService: Math.round(annualDebtService),
      cashFlow: Math.round(cashFlow),
      capRate: capRate.toFixed(1),
      cashOnCash: cashOnCash?.toFixed(1),
      grossYield: grossYield.toFixed(1),
      paybackYears: paybackYears === Infinity ? '∞' : paybackYears.toFixed(1),
      cash: Math.round(cash),
      sensitivities,
    };
  }, [priceTotal, areaM2, bezirk, plan, monthlyRentOverride]);

  if (!metrics) return null;
  return (
    <div data-testid="investment-metrics-panel">
      <h3>Investment estimates</h3>
      <p className={styles.note}>Based on {eur(metrics.cash)} upfront and {eur(metrics.monthlyRent)} in monthly rent.</p>
      <Facts rows={[
        ['Gross yield', metrics.grossYield + '%'],
        ['Cap rate', metrics.capRate + '%'],
        ['Cash flow per year', eur(metrics.cashFlow)],
        ['Cash-on-cash return', metrics.cashOnCash == null ? '—' : metrics.cashOnCash + '%'],
        ['Net operating income per year', eur(metrics.noi)],
        ['Loan payments per year', eur(metrics.annualDebtService)],
        ['Payback period', metrics.paybackYears + ' years'],
      ]} />
      <h4>How rent changes the return</h4>
      <table className={styles.table}>
        <thead><tr><th>Rent change</th><th>Annual cash flow</th><th>Cash-on-cash</th></tr></thead>
        <tbody>
          {metrics.sensitivities.map(row => (
            <tr key={row.rentPct} data-testid={'sensitivity-' + row.rentPct}>
              <th scope="row">{row.rentPct > 0 ? '+' : ''}{row.rentPct}%</th>
              <td>{eur(row.cashFlow)}</td>
              <td className={row.cashOnCash == null ? undefined : Number(row.cashOnCash) >= 0 ? styles.positive : styles.negative}>
                {row.cashOnCash == null ? '—' : row.cashOnCash + '%'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
