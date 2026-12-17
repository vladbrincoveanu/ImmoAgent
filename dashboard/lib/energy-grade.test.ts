import { expect, test } from '@jest/globals';
import { ENERGY_GRADES, energyGrade, energyGradeParam, normalizeEnergyGrade } from './energy-grade';

test('advertised HWB grades run from strongest to weakest, preserving A+ and A++', () => {
  expect(ENERGY_GRADES.slice(0, ENERGY_GRADES.indexOf('B') + 1)).toEqual(['A++', 'A+', 'A', 'B']);
  for (const grade of ENERGY_GRADES) {
    expect(energyGrade({ energy_class: ' ' + grade.toLowerCase() + ' ' })).toBe(grade);
    const encoded = new URLSearchParams({ grade }).toString();
    expect(energyGradeParam(new URLSearchParams(encoded).get('grade'))).toBe(grade);
    expect(energyGradeParam(new URLSearchParams('grade=' + grade).get('grade'))).toBe(grade);
  }
  for (const grade of [null, '', 'B+', 'A+++', 'B/C', 'fGEE A', 'A1', 'A or B', ['A'], 4]) {
    expect(normalizeEnergyGrade(grade)).toBeNull();
  }
});

test('heating demand alone cannot supply a missing class or upgrade a reported grade', () => {
  expect(energyGrade({ hwb_value: 10 })).toBeNull();
  expect(energyGrade({ energy_class: 'B', hwb_value: 55 })).toBe('B');
  expect(energyGrade({ energy_class: 'A', hwb_value: 38 })).toBe('A');
  expect(energyGrade({ energy_class: 'C', hwb_value: 65 })).toBe('C');
  expect(energyGrade({ energy_class: 'A+', hwb_value: 30.6 })).toBeNull();
  for (const hwb_value of [61, 110, NaN, Infinity, -1, 0, '45', [45]]) {
    expect(energyGrade({ energy_class: 'B', hwb_value })).toBeNull();
  }
});

test.each(['willhaben', 'immo_kurier', 'derstandard'])('%s needs a fresh HWB-specific extraction', source_enum => {
  const old = { source_enum, energy_class: 'A', hwb_value: 29 };
  expect(energyGrade(old)).toBeNull();
  expect(energyGrade({ ...old, hwb_class_verified: 'true' })).toBeNull();
  expect(energyGrade({ ...old, energy_class: 'B', hwb_class_verified: true })).toBe('B');
  expect(energyGrade({ source: source_enum, energy_class: 'A' })).toBeNull();
});
