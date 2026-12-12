'use client';

import { useState, type ReactNode } from 'react';

export function CoopFilters({ active, children }: { active: number; children: ReactNode }) {
  const [open, setOpen] = useState(active > 0);
  return (
    <>
      <button type="button" className="coop-toggle" aria-controls="coop-options" aria-expanded={open}
        onClick={() => setOpen(!open)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M2 7h3m6 0h11M2 17h11m6 0h3"/><circle cx="8" cy="7" r="3"/><circle cx="16" cy="17" r="3"/>
        </svg>
        Filters{active > 0 && ` (${active})`}
      </button>
      <div id="coop-options" hidden={!open}>{children}</div>
    </>
  );
}
