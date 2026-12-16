import type { ComponentPropsWithoutRef } from 'react';
import { districts } from '@/lib/district-names';
import { validateDistrict } from '@/lib/validators';

type Props = Omit<ComponentPropsWithoutRef<'select'>, 'children' | 'value'> & {
  value?: string;
  allLabel?: string;
};

export function DistrictSelect({ value, allLabel = 'All districts', ...props }: Props) {
  // Existing saved searches can use 2 or 02 instead of 1020.
  return (
    <select {...props} value={value === undefined ? undefined : validateDistrict(value) ?? ''}>
      <option value="">{allLabel}</option>
      {districts.map((name, i) => <option key={name} value={1010 + i * 10}>{i + 1}. {name}</option>)}
    </select>
  );
}
