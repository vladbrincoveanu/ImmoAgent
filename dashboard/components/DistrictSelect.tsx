import type { ComponentPropsWithoutRef } from 'react';
import { districts } from '@/lib/district-names';
import { validateDistrict } from '@/lib/validators';

type Props = Omit<ComponentPropsWithoutRef<'select'>, 'children' | 'value'> & {
  value?: string;
  allLabel?: string;
};

export function DistrictSelect({ value, allLabel = 'All districts', ...props }: Props) {
  // The filter drawer can choose several districts. Show that choice here instead of "All districts".
  const several = value?.includes(',');
  // Existing saved searches can use 2 or 02 instead of 1020.
  return (
    <select {...props} value={value === undefined || several ? value : validateDistrict(value) ?? ''}>
      <option value="">{allLabel}</option>
      {several && <option value={value}>{value!.split(',').length} districts</option>}
      {districts.map((name, i) => <option key={name} value={1010 + i * 10}>{i + 1}. {name}</option>)}
    </select>
  );
}

const choices = districts.map((name, i) => ({ code: String(1010 + i * 10), label: `${i + 1}. ${name}` }));

/** One field for no, one or several districts. */
export function DistrictPicker({ value, change }: { value: string; change: (district: string) => void }) {
  const codes = value.split(',').map(validateDistrict);
  const chosen = choices.filter(({ code }) => codes.includes(code));
  const set = (next: typeof choices) => change(next.map(({ code }) => code).join(','));
  return <div role="group" aria-labelledby="district-label" className="col-span-full">
    <span id="district-label" className="field-label">District</span>
    <details className="district-picker">
      <summary aria-describedby="district-label">
        {!chosen.length ? 'All districts' : chosen.length < 3 ? chosen.map(({ label }) => label).join(', ')
          : chosen.length + ' districts'}
      </summary>
      <div className="option-list">
        <label className="option-row col-span-full">
          <input type="checkbox" checked={!chosen.length} onChange={() => change('')} />All districts
        </label>
        {choices.map(choice => <label key={choice.code} className="option-row">
          <input type="checkbox" checked={chosen.includes(choice)}
            onChange={event => set(choices.filter(item => item === choice ? event.target.checked : chosen.includes(item)))} />
          {choice.label}
        </label>)}
      </div>
    </details>
  </div>;
}
