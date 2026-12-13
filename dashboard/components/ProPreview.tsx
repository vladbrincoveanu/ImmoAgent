'use client';

import { useState } from 'react';
import { districts } from '@/lib/district-names';

type Example = { postcode: string; rent: number; funds: number; rooms: number; area: number; id: string };
const example = { postcode: '1020', rent: 845, funds: 7600, rooms: 3, area: 74 };
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 });

export function ProPreview({ flat }: { flat?: Example | null }) {
  const [ask, setAsk] = useState(false);
  const { postcode, rent, funds, rooms, area } = flat ?? example;
  const district = districts[Number(postcode.slice(1, 3)) - 1];
  const budget = number.format((Math.floor(rent / 100) + 1) * 100);
  return (
    <div className="pro-example" aria-label="Pro examples" role="group">
      <div className="example-modes">
        <button type="button" aria-pressed={!ask} onClick={() => setAsk(false)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7ZM10 21h4" />
          </svg>
          Co-op alert
        </button>
        <button type="button" aria-pressed={ask} onClick={() => setAsk(true)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 4h16v13H9l-5 4zM8 9h8m-8 4h5"/>
          </svg>
          Ask via MCP
        </button>
      </div>
      <div className="example-body" aria-live="polite">
        {ask ? <>
          <p>“What’s the upfront cost for a co-op under €{budget} in {postcode}?”</p>
          <span>One match at €{number.format(rent)}/month lists a €{number.format(funds)} contribution.</span>
        </> : <>
          <p>Co-op in {district}</p>
          <span>{rooms} {rooms === 1 ? 'room' : 'rooms'} · {number.format(area)} m² · €{number.format(rent)}/month</span>
          <span>Upfront contribution · €{number.format(funds)}</span>
        </>}
      </div>
      <small>{flat ? <>Sample {ask ? 'answer' : 'alert'} · <a href={'/dashboard/listings/' + flat.id}>View this flat</a></> : 'Illustrative example'}</small>
    </div>
  );
}
