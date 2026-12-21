import type { Document } from 'mongodb';
import rules from '../data/living-area-rules.json';
import verified from '../data/verified-living-areas.json';

// Scan all labels together so adjacent fields cannot reuse each other's number.
// Captures are [label, amount, null, null] or [null, null, amount, label].
const labels = [rules.living, rules.weighted, rules.outside].join('|');
const regex = new RegExp(rules.measurement.replaceAll('LABEL', labels).replaceAll('AMOUNT', rules.amount), 'i');
function measurements(label: string) {
  const matching = { $filter: { input: '$$hits', as: 'hit', cond: { $regexMatch: {
    input: { $ifNull: [{ $first: '$$hit.captures' }, { $last: '$$hit.captures' }] }, regex: new RegExp('^' + label + '$', 'i'),
  } } } };
  return { $setUnion: [[], { $map: {
    input: matching, as: 'hit',
    in: { $toDouble: { $replaceAll: { input: { $ifNull: [
      { $arrayElemAt: ['$$hit.captures', 1] }, { $arrayElemAt: ['$$hit.captures', 2] },
    ] }, find: ',', replacement: '.' } } },
  } }] };
}

const field = (name: string) => ({ $cond: [{ $eq: [{ $type: '$' + name }, 'string'] }, '$' + name, ''] });
const outside = { $setUnion: [measurements(rules.outside), { $cond: [
  { $and: [{ $isNumber: '$free_area_m2' }, { $gt: ['$free_area_m2', 0] }] }, ['$free_area_m2'], [],
] }] };
// A balcony can confirm a separately stated size. Never estimate one by subtraction.
const reconciles = { $and: [
  { $eq: [{ $size: '$$outside' }, 1] },
  { $or: rules.shares.map(share => ({ $lte: [{ $abs: { $subtract: [
    { $subtract: ['$area_m2', '$$size'] }, { $multiply: [share, { $first: '$$outside' }] },
  ] } }, rules.rounding_m2] })) },
] };
const corroborated = { $let: {
  vars: { weighted: measurements(rules.weighted), outside, size: { $first: '$$sizes' } },
  in: { $cond: [
    { $cond: [
      { $gt: [{ $size: '$$weighted' }, 0] },
      { $eq: ['$$weighted', ['$area_m2']] }, reconciles,
    ] },
    '$$size', null,
  ] },
} };

const input = { $concat: [field('title'), ' | ', field('description'), ' | ', field('purchase_description')] };
const mentions = (label: string) => ({ $regexMatch: { input, regex: new RegExp(label, 'i') } });
// Parsing every ad took longer than the rest of a citywide search. An area can only be
// corrected when the text names a living area and there is something to corroborate it.
const disclosed = { $cond: [{ $and: [
  mentions(rules.living),
  { $or: [{ $gt: ['$free_area_m2', 0] }, mentions(rules.weighted + '|' + rules.outside)] },
] }, { $let: {
  vars: { hits: { $regexFindAll: { input, regex } } },
  in: { $let: {
    vars: { sizes: measurements(rules.living) },
    in: { $cond: [{ $and: [
      { $eq: [{ $size: '$$sizes' }, 1] },
      { $not: [{ $regexMatch: { input, regex: new RegExp(rules.range, 'i') } }] },
    ] }, corroborated, null] },
  } },
} }, null] };

// Resolve only once, after grouping on the original observation. The price can
// change independently of the size, so always use the selected ad's current ask.
const candidate = { $switch: {
  branches: [
    { case: { $or: [
      { $eq: ['$is_genossenschaft', true] }, { $eq: ['$coop_kind', 'private_transfer'] },
      { $not: [{ $isNumber: '$area_m2' }] },
    ] }, then: null },
    ...verified.map(area => ({ case: { $and: [
      { $eq: ['$area_m2', area.weighted_m2] },
      { $or: [{ $eq: ['$property_id', area.property_id] }, { $in: ['$url', area.urls] }] },
    ] }, then: area.living_m2 })),
    { case: { $eq: ['$area_m2', '$purchase_area.weighted_m2'] }, then: '$purchase_area.living_m2' },
  ], default: disclosed,
} };
const correct = { $and: [
  { $isNumber: '$_living' }, { $gt: ['$_living', 0] }, { $lt: ['$_living', '$area_m2'] },
] };
export const livingAreaStages: Document[] = [
  { $set: { _living: candidate } },
  { $set: {
    area_m2: { $cond: [correct, '$_living', '$area_m2'] },
    price_per_m2: { $cond: [correct, { $cond: [
      { $isNumber: '$price_total' }, { $divide: ['$price_total', '$_living'] }, null,
    ] }, '$price_per_m2'] },
  } },
  { $unset: '_living' },
];
