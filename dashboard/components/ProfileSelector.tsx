'use client';

import { useId } from 'react';
import { useFilters } from '@/lib/useFilters';
import type { SortOption } from '@/lib/filters';
import { PROFILES, DEFAULT_PROFILE, buyerProfile } from '@/lib/profile';

interface ProfileSelectorProps {
  value?: string;
  sortBy?: SortOption;
  onChange?: (next: string) => void;
}

export function ProfileSelector({ value, sortBy, onChange }: ProfileSelectorProps = {}) {
  const current = buyerProfile(value);
  const hint = useId();

  return (
    <div className="flex items-center gap-2 max-w-full">
      <span className="text-sm font-medium text-gray-700">Buyer profile</span>
      <select
        data-testid="profile-selector"
        value={current.key}
        aria-describedby={hint}
        onChange={(e) => onChange?.(e.target.value)}
        className="min-w-0 max-w-full rounded-md border border-border bg-white px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent text-gray-700"
        aria-label="Buyer profile"
      >
        {PROFILES.map((p) => (
          <option key={p.key} value={p.key} title={p.description}>
            {p.label}
          </option>
        ))}
      </select>
      <p className={sortBy ? 'mt-2 text-sm text-muted' : 'sr-only'} id={hint} aria-live="polite">
        {current.description} Missing details can lower scores.{' '}
        {sortBy && (sortBy === 'score_desc'
          ? 'Higher scores appear first.'
          : 'Select Highest score to rank homes by this profile.')}
      </p>
    </div>
  );
}

// Keep the selected priorities visible after the filter sheet closes.
export function ActiveProfile({ className }: { className: string }) {
  const { profile, sortBy, genossenschaft, update } = useFilters();
  if (genossenschaft || profile === DEFAULT_PROFILE) return null;
  const { label, description } = buyerProfile(profile);
  return (
    <p className={`text-sm text-muted ${className}`} aria-live="polite">
      <strong className="font-medium text-heading">{label}</strong> · {description}
      {sortBy !== 'score_desc' && <>
        {' '}<button type="button" className="font-medium text-heading underline underline-offset-4"
          onClick={() => update({ sortBy: 'score_desc' })}>Rank by score</button>
      </>}
    </p>
  );
}
