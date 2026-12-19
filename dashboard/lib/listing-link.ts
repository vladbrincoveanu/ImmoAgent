export function sourceLink(value: unknown) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return null;
  return url.href;
}

// Page-one offers use the index URL as their database key. Later pages
// can have the provider URL itself as the key. Neither key needs rewriting.
export function providerLink(builderUrl: unknown, original: unknown) {
  for (const candidate of [builderUrl, original]) {
    const link = sourceLink(candidate);
    if (link && !/(^|\.)(mygewo|willhaben)\.at\.?$/i.test(new URL(link).hostname)) return link;
  }
  return null;
}
