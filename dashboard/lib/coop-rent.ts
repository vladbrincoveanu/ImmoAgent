export const RENT_BUCKETS = [
  { value: '0-500', label: 'up to €500', max: 500 },
  { value: '500-749', label: '€500–749', min: 500, max: 749 },
  { value: '750-999', label: '€750–999', min: 750, max: 999 },
  { value: '1000-', label: '€1,000+', min: 1000 },
];

/** The VALUES are the German strings stored in `special_features` and matched
 * verbatim by the `$in` query — only the visible label is translated. Renaming
 * a value here would silently stop matching every scraped row. */
export const FEATURE_OPTIONS = [
  { value: 'Garten', label: 'Garden' },
  { value: 'Loggia', label: 'Loggia' },
  { value: 'Balkon', label: 'Balcony' },
  { value: 'Terrasse', label: 'Terrace' },
] as const;
