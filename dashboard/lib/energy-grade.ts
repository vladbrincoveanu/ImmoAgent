import type { Document } from 'mongodb';

// Comparable HWB bands, strongest first. The overall efficiency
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

// Use a single numeric reference for all certificates, regardless of their
// edition. A++ and A+ are extra legacy thresholds within the 2025 A band.
export const upper: Record<EnergyGrade, number> = {
  'A++': 10, 'A+': 15, A: 40, B: 60, C: 75, D: 85, E: 100, F: 120, G: Number.MAX_VALUE,
};

export function energyGrade(row: Document): EnergyGrade | null {
  const hwb = row.hwb_value;
  return typeof hwb === 'number' && hwb > 0 ? ENERGY_GRADES.find(grade => hwb <= upper[grade]) ?? null : null;
}

export function energyGradeQuery(minimum: string): Document {
  const grade = normalizeEnergyGrade(minimum);
  return { hwb_value: { $type: 'number', $gt: 0, $lte: grade ? upper[grade] : 0 } };
}
