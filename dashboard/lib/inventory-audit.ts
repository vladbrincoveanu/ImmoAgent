import type { Db, Document } from 'mongodb';
import { coerceDateExpr } from './mongo-date';
import { date } from './tenure-patterns';

// Read only. Retain the source counts so changes in coverage can be separated
// from exclusions after the event. Never log listing text or customer data.
export async function auditInventory(db: Db, now = Date.now()) {
  const count = (test: Document) => ({ $sum: { $cond: [test, 1, 0] } });
  const missing = (field: string) => count({ $in: [{ $ifNull: ['$' + field, null] }, [null, '', 'unknown']] });
  const term = (...statuses: string[]) => ({ $in: ['$availability_status', statuses] });
  // A known end is a stored date or one whole date as the tenancy reader writes it, without a zero day or month.
  const end = '$advertised_lease_end';
  const knownEnd = { $regexMatch: {
    input: { $cond: [{ $eq: [{ $type: end }, 'date'] }, { $dateToString: { date: end, format: '%Y-%m-%d' } },
      { $trim: { input: { $convert: { input: end, to: 'string', onError: '', onNull: '' } } } }] },
    regex: new RegExp(String.raw`^(?!0?0\b|\d{1,2}\.\s?0?0\.|20\d\d-(?:\d\d-)?00)${date}$`, 'i'),
  } };
  const ago = (days: number) => new Date(now - days * 86400000);
  return db.collection('listings').aggregate([
    { $match: { is_genossenschaft: { $ne: true }, coop_kind: { $ne: 'private_transfer' } } },
    { $set: { observed: coerceDateExpr({ $ifNull: ['$processed_at', null] }), inactive: { $or: [
      { $eq: ['$listing_status', 'taken'] }, { $eq: ['$url_is_valid', false] },
    ] } } },
    { $group: { _id: { source: { $ifNull: ['$source_enum', '$source'] }, inactive: '$inactive' },
      ads: { $sum: 1 }, stale: count({ $lt: ['$observed', ago(7)] }),
      expiredLast48h: count({ $and: [{ $gte: ['$observed', ago(9)] }, { $lt: ['$observed', ago(7)] }] }),
      expiring48h: count({ $and: [{ $gte: ['$observed', ago(7)] }, { $lt: ['$observed', ago(5)] }] }),
      missingTenancy: missing('availability_status'),
      // Stored-field coverage: fixedTerm + endInapplicable + termUnknown = ads. See docs/buyer-rollout.md.
      fixedTerm: count(term('rented_befristet')),
      fixedTermMissingEnd: count({ $and: [term('rented_befristet'), { $not: [knownEnd] }] }),
      endInapplicable: count(term('vacant', 'rented_unbefristet')),
      termUnknown: count({ $not: [term('rented_befristet', 'vacant', 'rented_unbefristet')] }),
      missingHandover: missing('available_from'), missingLand: missing('leasehold'),
      headlineOnly: count({ $and: [{ $eq: ['$description', '$title'] }, { $not: ['$purchase_description'] }] }),
    } }, { $sort: { '_id.source': 1, '_id.inactive': 1 } },
  ]).toArray().then(rows => rows.map(({ _id, ...counts }) => ({ ..._id, ...counts })));
}
