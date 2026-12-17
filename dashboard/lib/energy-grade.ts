import type { Document } from 'mongodb';

// Explicit advertised HWB classes, strongest first. The overall efficiency
// factor (fGEE) and final energy demand (EEB) are separate measures.
export const ENERGY_GRADES = ['A++', 'A+', 'A', 'B', 'C', 'D', 'E', 'F', 'G'] as const;
export type EnergyGrade = typeof ENERGY_GRADES[number];

export function normalizeEnergyGrade(value: unknown): EnergyGrade | null {
  if (typeof value !== 'string') return null;
  const grade = value.trim().toUpperCase();
  return ENERGY_GRADES.find(candidate => candidate === grade) ?? null;
}

export function energyGradeParam(value: string | null): EnergyGrade | null {
  // URLSearchParams treats each unescaped + in a hand-written URL as a space.
  return normalizeEnergyGrade(value?.replace(/ /g, '+'));
}

// OIB Richtlinie 6 §6 (2019 and 2025). Certificate editions use different
// bands, so numeric heating demand can veto an impossible high rating but
// cannot supply or upgrade a missing class. Existing ads have no edition.
const upper: Record<EnergyGrade, number> = {
  'A++': 10, 'A+': 15, A: 40, B: 60, C: 100, D: 150, E: 200, F: 250, G: Number.MAX_VALUE,
};

// Earlier scrapers could capture a different efficiency label (EEB or fGEE).
// Wait for the next scrape rather than treating those historical rows as HWB.
const legacySources = ['willhaben', 'immo_kurier', 'derstandard'];

export function energyGrade(row: Document): EnergyGrade | null {
  if (legacySources.includes(row.source_enum ?? row.source) && row.hwb_class_verified !== true) return null;
  const grade = normalizeEnergyGrade(row.energy_class);
  const hwb = row.hwb_value;
  if (!grade || hwb == null) return grade;
  return typeof hwb === 'number' && hwb > 0 && hwb <= upper[grade] ? grade : null;
}

export function energyGradeQuery(minimum: string): Document {
  const threshold = normalizeEnergyGrade(minimum);
  const accepted = threshold ? ENERGY_GRADES.slice(0, ENERGY_GRADES.indexOf(threshold) + 1) : [];
  const text = { $convert: { input: '$energy_class', to: 'string', onNull: '', onError: '' } };
  const maxHwb = { $switch: {
    branches: ENERGY_GRADES.map(grade => ({ case: { $eq: ['$$grade', grade] }, then: upper[grade] })),
    default: 0,
  } };
  const validHwb = { $and: [
    { $isNumber: '$hwb_value' }, { $gt: ['$hwb_value', 0] }, { $lte: ['$hwb_value', maxHwb] },
  ] };
  const legacySource = { $in: [{ $ifNull: ['$source_enum', '$source'] }, legacySources] };
  return { $expr: { $let: {
    vars: { grade: { $toUpper: { $trim: { input: text } } } },
    in: { $and: [
      { $in: ['$$grade', accepted] },
      { $or: [{ $not: [legacySource] }, { $eq: ['$hwb_class_verified', true] }] },
      { $or: [{ $eq: [{ $ifNull: ['$hwb_value', null] }, null] }, validHwb] },
    ] },
  } } };
}
