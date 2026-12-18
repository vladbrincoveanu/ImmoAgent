'use client';

import { useState } from 'react';
import { eur, monthlyPayment } from '@/lib/financing';
import styles from './ListingDetail.module.css';

// Austrian bank LTV bands and interest rates (2026 indicative).
// Source: BAWAG/Erste/Raiffeisen public rate sheets (illustrative).
interface BankTier {
  ltvMax: number; // max LTV ratio
  fixedRate: number; // 20yr fixed, indicative
  variableMargin: number; // Euribor + margin
  processingFeePct: number; // % of loan
}

interface Bank {
  name: string;
  tiers: BankTier[];
}

const BANKS: Bank[] = [
  {
    name: 'BAWAG',
    tiers: [
      { ltvMax: 0.6, fixedRate: 2.9, variableMargin: 0.6, processingFeePct: 0.5 },
      { ltvMax: 0.8, fixedRate: 3.3, variableMargin: 0.9, processingFeePct: 0.5 },
      { ltvMax: 0.9, fixedRate: 3.6, variableMargin: 1.2, processingFeePct: 0.5 },
      { ltvMax: 1.0, fixedRate: 4.1, variableMargin: 1.7, processingFeePct: 0.5 },
    ],
  },
  {
    name: 'Erste Bank',
    tiers: [
      { ltvMax: 0.6, fixedRate: 2.8, variableMargin: 0.55, processingFeePct: 0.5 },
      { ltvMax: 0.8, fixedRate: 3.2, variableMargin: 0.85, processingFeePct: 0.5 },
      { ltvMax: 0.9, fixedRate: 3.5, variableMargin: 1.15, processingFeePct: 0.5 },
      { ltvMax: 1.0, fixedRate: 4.0, variableMargin: 1.65, processingFeePct: 0.5 },
    ],
  },
  {
    name: 'Raiffeisen',
    tiers: [
      { ltvMax: 0.6, fixedRate: 2.95, variableMargin: 0.65, processingFeePct: 0.5 },
      { ltvMax: 0.8, fixedRate: 3.35, variableMargin: 0.9, processingFeePct: 0.5 },
      { ltvMax: 0.9, fixedRate: 3.65, variableMargin: 1.2, processingFeePct: 0.5 },
      { ltvMax: 1.0, fixedRate: 4.15, variableMargin: 1.7, processingFeePct: 0.5 },
    ],
  },
];

interface BankFinancingPanelProps {
  priceTotal: number | null;
  downPaymentPct?: number;
  years?: number;
}

export function BankFinancingPanel({ priceTotal, downPaymentPct = 20, years = 25 }: BankFinancingPanelProps) {
  const [showFull, setShowFull] = useState(false);

  if (!priceTotal || priceTotal <= 0) return null;
  const ltv = (100 - downPaymentPct) / 100;
  const loan = priceTotal * ltv;
  const equity = priceTotal - loan;

  const rows = BANKS.map((b) => {
    const tier = b.tiers.find((t) => ltv <= t.ltvMax) || b.tiers[b.tiers.length - 1];
    const rate = tier.fixedRate;
    const monthly = Math.round(monthlyPayment(loan, rate, years));
    const fee = Math.round(loan * (tier.processingFeePct / 100));
    return { bank: b, tier, rate, monthly, fee };
  });

  const lowest = Math.min(...rows.map(row => row.monthly));

  return (
    <div data-testid="bank-financing-panel">
      <h3>Bank comparison</h3>
      <p className={styles.note}>Illustrative 20-year fixed rates. Payments assume the same rate over the full {years}-year term with {downPaymentPct}% down.</p>
      <table className={styles.table}>
        <thead><tr><th>Bank</th><th>Rate</th><th>Payment</th></tr></thead>
        <tbody>
          {rows.map(({ bank, tier, rate, monthly, fee }) => (
            <tr key={bank.name} data-testid={'bank-rate-' + bank.name.toLowerCase().replace(/\s+/g, '-')}>
              <th scope="row">{bank.name}{showFull && <small>Up to {Math.round(tier.ltvMax * 100)}% LTV</small>}</th>
              <td>{rate.toFixed(2)}%</td>
              <td className={monthly === lowest ? styles.positive : undefined}>
                {eur(monthly)}/mo
                {monthly === lowest && <small>Lowest payment</small>}
                {showFull && <small>{eur(fee)} fee</small>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className={styles.more} onClick={() => setShowFull(!showFull)} aria-expanded={showFull}>
        {showFull ? 'Hide fees and limits' : 'Show fees and limits'}
      </button>
      {showFull && <p className={styles.note}>
        Loan of {eur(loan)} with {eur(equity)} in equity. Processing fees are part of the upfront allowance.
      </p>}
    </div>
  );
}
