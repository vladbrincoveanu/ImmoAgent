// Keep campaign links shareable without forwarding other query strings.
export function campaignSource(value: unknown) {
  return typeof value === 'string' && /^[a-z0-9_-]{1,48}$/i.test(value) ? value.toLowerCase() : '';
}

export function campaignLink(path: string, value: unknown) {
  const source = campaignSource(value);
  return source ? path + '?utm_source=' + source : path;
}
