'use client';

import { useState } from 'react';

export function ProPreview() {
  const [ask, setAsk] = useState(false);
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
          <p>“Find me a co-op in 1020 under €900 a month.”</p>
          <span>One match at €845/month with €7,600 upfront.</span>
        </> : <>
          <p>New co-op in Leopoldstadt</p>
          <span>3 rooms · 74 m² · €845/month</span>
        </>}
      </div>
      <small>Illustrative example</small>
    </div>
  );
}
