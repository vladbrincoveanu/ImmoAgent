const key = 'immo-own-device';

// Blocked storage throws, and visit counting must never break the page.
export function markOwnDevice() {
  try { localStorage.setItem(key, '1'); } catch { /* This browser keeps being counted. */ }
}

export function ownDevice() {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}
