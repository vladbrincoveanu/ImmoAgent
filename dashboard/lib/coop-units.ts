import type { Document } from 'mongodb';

// A GESIBA flat has two public URLs. Restrict both forms to the provider host.
// Other providers often link to a shared availability page, never a unit ID.
const detail = /^https?:\/\/(?:www\.)?gesiba\.at\/[^?#]*\?(?:[^#]*&)?objektnummer=(\d{15})(?:[&#]|$)/i;
const slug = /^https?:\/\/(?:www\.)?gesiba\.at\/[^?#]*-(\d{15})\/?(?:[?#]|$)/i;
const street = /^(?!\s*(?:1\d{3}\s*)?(?:Wien)?\s*$).*?[a-zäöüß]/i;

export function gesibaUnit(url: string) {
  return url.match(detail)?.[1] ?? url.match(slug)?.[1];
}

export function hasStreet(address: string) {
  return street.test(address);
}

function unitNumber(field: string) {
  const input = { $convert: { input: field, to: 'string', onNull: '', onError: '' } };
  return [detail, slug].map(regex => ({ $let: {
    vars: { hit: { $regexFind: { input, regex } } }, in: { $first: '$$hit.captures' },
  } }));
}

// Run after the active rental check, before applying search filters, sorting
// or counting. A new postcode-only alias must not displace a usable street.
export function distinctCoopUnits(): Document[] {
  return [
    { $set: { _street: { $regexMatch: {
      input: { $convert: { input: '$address', to: 'string', onNull: '', onError: '' } }, regex: street,
    } } } },
    { $group: {
      _id: { $ifNull: [...unitNumber('$builder_url'), ...unitNumber('$url'), '$_id'] },
      best: { $top: { sortBy: { _street: -1, processed_at: -1, _id: -1 }, output: '$$ROOT' } },
    } },
    { $replaceWith: '$best' },
    { $unset: '_street' },
  ];
}
