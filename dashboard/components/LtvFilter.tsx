import { defaultFees, percent } from '@/lib/financing';

export function LtvFilter({ value, change }: { value: string; change: (value: string) => void }) {
  const options = [100, 95, 90, 85, 80, 75, 70, 65, 60, 55, 50, 40, 30, 20, 10, 0];
  if (value && !options.includes(Number(value))) options.push(Number(value));
  return (
    <label title="Loan as a percentage of the purchase price (LTV)">Highest loan share
      <select value={value} onChange={event => change(event.target.value)} data-testid="ltv-filter">
        <option value="">Bank estimate</option>
        {options.map(n => <option key={n} value={n}>{n}%</option>)}
      </select>
    </label>
  );
}

export function FeesFilter({ value, change }: { value: string; change: (value: string) => void }) {
  return (
    <label>Fees &amp; charges (%)
      <input type="number" step="0.01" value={value} min={0} max={100} placeholder={String(defaultFees)}
        onChange={event => {
          const raw = event.target.value;
          if (!raw || percent(raw) != null) change(raw);
        }} />
    </label>
  );
}
