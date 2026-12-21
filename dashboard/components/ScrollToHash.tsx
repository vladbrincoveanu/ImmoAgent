'use client';

import { useEffect } from 'react';

/** Render inside a streamed section. The browser may look for the link's #target before it is revealed. */
export function ScrollToHash() {
  useEffect(() => {
    if (location.hash && window.scrollY === 0) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);
  return null;
}
