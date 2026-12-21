import type { Document } from 'mongodb';

export type RankingPreferences = {
  districts?: Record<string, number>;
  graetzl?: Record<string, number>;
  addresses?: Record<string, string>;
};

export type Ranking = {
  version: string; score: number; earned: number; assessed: number; pending: number;
  neutral: Record<string, number>; fixed: number; confidence: 'low' | 'medium' | 'high';
  preference: number | null; preferenceSource: string; district: string;
  graetzl: string | null; graetzlId: number | null; verified: boolean;
  location: number; walking: number; walkDate?: string; verification: string | null;
  access: { kind: string; second: boolean; name?: string; minutes?: number; stepFree?: boolean | null;
    max: number; points: number | null }[];
  surroundings: {
    quiet: number | null; air: number | null; green: number | null;
    points: number; pending: number; lost: number; extra: number;
    warnings: { kind: string; loss: number; severe?: boolean; source: string; date: string }[];
    evidence: { kind: string; source: string; date: string; modelled?: boolean }[];
  };
  value: { points: number | null; unknown: string[]; count: number; scope?: string; projects?: number;
    rate?: number; median?: number; lower?: number; delta?: number; exceptional?: boolean;
    adjustment?: number; unresolved?: boolean };
};

export function purchaseScorer(market: Document[], preferences?: RankingPreferences): (ad: Document) => Ranking;
export function areaPreference(preferences: RankingPreferences, district: string, graetzl: number | null):
  { exception?: number; preference: number | null };
export function total(points: number): number;
