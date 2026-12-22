export const minBudget = 100_000;
export const maxBudget = 1_000_000;
export const budgetStep = 25_000;
export const startBudget = 400_000;

// Homes per price step for each postcode. An empty postcode holds homes without a known district.
export type BudgetCounts = Record<string, number[]>;

export function priceSteps(counts: BudgetCounts, district = '') {
  const rows = district ? [counts[district] ?? []] : Object.values(counts);
  return Array.from({ length: (maxBudget - minBudget) / budgetStep + 1 },
    (_, i) => rows.reduce((sum, row) => sum + (row[i] ?? 0), 0));
}

export function homesWithin(counts: BudgetCounts, budget: number, district = '') {
  return priceSteps(counts, district).slice(0, (budget - minBudget) / budgetStep + 1)
    .reduce((sum, n) => sum + n, 0);
}
