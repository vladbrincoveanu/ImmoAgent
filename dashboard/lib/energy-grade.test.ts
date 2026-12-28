import { expect, test } from '@jest/globals';
import { ENERGY_GRADES, energyGrade, energyGradeParam, normalizeEnergyGrade } from './energy-grade';

test('advertised HWB grades run from strongest to weakest, preserving A+ and A++', () => {
  expect(ENERGY_GRADES.slice(0, ENERGY_GRADES.indexOf('B') + 1)).toEqual(['A++', 'A+', 'A', 'B']);
  for (const grade of ENERGY_GRADES) {
    expect(normalizeEnergyGrade(' ' + grade.toLowerCase() + ' ')).toBe(grade);
    expect(energyGrade({ energy_class: grade })).toBeNull();
    const encoded = new URLSearchParams({ grade }).toString();
    expect(energyGradeParam(new URLSearchParams(encoded).get('grade'))).toBe(grade);
    expect(energyGradeParam(new URLSearchParams('grade=' + grade).get('grade'))).toBe(grade);
  }
  for (const grade of [null, '', 'B+', 'A+++', 'B/C', 'fGEE A', 'A1', 'A or B', ['A'], 4]) {
    expect(normalizeEnergyGrade(grade)).toBeNull();
  }
});

test('compares numeric HWB even when the certificate edition or letter is missing', () => {
  expect(energyGrade({ hwb_value: 10 })).toBe('A++');
  expect(energyGrade({ source_enum: 'findmyhome', hwb_value: 14.5 })).toBe('A+');
  expect(energyGrade({ source_enum: 'immo_sn', hwb_value: 55 })).toBe('B');
  expect(energyGrade({ energy_class: 'A+', hwb_value: 30.6 })).toBe('A');
  expect(energyGrade({ energy_class: 'C', hwb_value: 90 })).toBe('E');
  for (const hwb_value of [NaN, Infinity, -1, 0, '45', [45]]) {
    expect(energyGrade({ energy_class: 'B', hwb_value })).toBeNull();
  }
});

it('withholds an exceptional HWB band when the verified HWB letter contradicts both scales', () => {
  const ad = { hwb_value: 2.95, energy_class: 'B', hwb_class_verified: true };
  expect(energyGrade(ad)).toBeNull();
  expect(energyGrade({ ...ad, hwb_class_verified: false })).toBe('A++');
  expect(energyGrade({ ...ad, energy_class: 'A' })).toBe('A++');
  expect(energyGrade({ ...ad, hwb_value: 29.5 })).toBe('A');
});
