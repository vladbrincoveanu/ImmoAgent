import { expect, test } from '@jest/globals';
import { isCommissionFree } from './commission-free';

test.each([
  { is_provisionsfrei: true },
  { is_provisionsfrei: 1 },
  { maklerprovision_pct: 0 },
  // Unknown fees were persisted as false, even on explicitly free ads.
  { title: 'Provisionsfreier Erstbezug', is_provisionsfrei: false, maklerprovision_pct: null },
  { title: 'PROVISIONSFREI!! Helle Dachwohnung' },
  { title: 'Gartenwohnung ohne Maklerprovision' },
  { title: 'Provision frei · Wohnung' },
  { title: 'KÄUFERPROVISIONSFREI!' },
  { description: 'Sofort verfügbar. Provisionsfrei!' },
  { description: 'Keine Maklerprovision.' },
  { title: 'Keine Käuferprovision!' },
  { title: '0,00 % Provision' },
  { title: 'Neubau', description: 'Käuferprovision: 0 % des Kaufpreises' },
  { description: 'Der Verkauf erfolgt provisionsfrei.' },
  { description: 'Provisionsfrei für den Käufer!' },
  { description: 'Provision: 0,00 EUR für Käufer' },
  { description: 'Käuferprovision: keine' },
  { description: 'Käufercourtage entfällt.' },
  { title: 'Courtagefrei für den Käufer' },
  { description: 'Die Wohnung ist für Käufer provisionsfrei!' },
  { description: 'Es fällt keine Maklerprovision an.' },
  { description: 'Provisionsfrei für den Käufer\nBei Fragen rufen Sie an.' },
  { description: 'Für den Käufer fällt keine Provision an.' },
  { purchase_description: 'Provision: Provision bezahlt der Abgeber' },
  { description: 'Die Provision übernimmt der Verkäufer.' },
])('accepts explicit evidence of no buyer commission %j', row => {
  expect(isCommissionFree(row)).toBe(true);
});

test.each([
  {},
  { is_provisionsfrei: false },
  { is_provisionsfrei: 'false', maklerprovision_pct: '0' },
  { title: 'Privatverkauf · keine Makleranfragen', seller_type: 'private' },
  { description: 'Auch weitere provisionsfreie Angebote verfügbar.' },
  { title: 'Nicht provisionsfrei' },
  { title: 'Provisionsfrei', description: 'Käufercourtage: 3 % zzgl. USt.' },
  { title: 'Courtagefrei für den Verkäufer' },
  { title: 'Provisionsfrei', description: 'Käufercourtage entfällt nicht' },
  { title: 'Käuferprovision: keine Angabe' },
  { description: 'Käuferprovision entfällt bei Vertragsabschluss bis Freitag.' },
  { title: 'Courtagepflichtig', maklerprovision_pct: 0 },
  { description: 'Es fällt keine Provision an, wenn Sie bis Freitag kaufen.' },
  { description: 'Die Wohnung ist für Verkäufer provisionsfrei.' },
  { description: 'Die Wohnung ist provisionsfrei für den Käufer, wenn Sie bis Freitag zusagen.' },
  { description: 'Für den Verkäufer fällt keine Provision an.' },
  { description: 'Die Wohnung ist für Käufer provisionsfrei, wenn Sie bis Freitag zusagen.' },
  { description: 'Provision bezahlt der Abgeber. Käuferprovision: 3 % zzgl. USt.' },
  { title: 'Nicht 0 % Provision' },
  { title: 'Provisionsfrei?' },
  { title: 'Provisionsfrei', description: 'Provision für den Käufer: 3 %' },
  { title: 'Ohne Maklerprovision', description: 'Käuferprovision i.H.v. 3,6 % des Kaufpreises' },
  { title: 'Keine provisionsfreie Wohnung' },
  { title: 'Nicht mehr ohne Provision' },
  { title: 'Provisionsfrei für Verkäufer' },
  { title: 'Für den Verkäufer provisionsfrei' },
  { title: 'Für den Verkäufer ohne Provision' },
  { title: '0 % Provision für Verkäufer' },
  { title: 'Verkäuferprovision: 0 %' },
  { description: 'Verkäuferprovision: 0 %', maklerprovision_pct: 0 },
  { title: ['Provisionsfrei'], maklerprovision_pct: [0] },
  { title: 'Provisionsfrei für den Vermieter' },
  { description: 'Fragen Sie nach weiteren Wohnungen ohne Provision!' },
  { title: 'Provisionsfreie Beratung und Besichtigung' },
  { title: 'NICHT PROVISIONS-FREI' },
  { title: '0,5% Käuferprovision' },
  { title: '0% Provision', description: 'Käuferprovision 1.500 €' },
  { title: 'Provisionsfrei', description: 'Provision: EUR 3.000' },
  { title: 'Provisionsfrei', maklerprovision_pct: 3 },
  { is_provisionsfrei: true, maklerprovision_pct: 3.6 },
  { title: '3,0 % Provision' },
  { title: 'Provisionsfrei', description: 'Käuferprovision: 3 % zzgl. USt.' },
  { title: 'Provisionsfrei', description: '3,6 % Maklerprovision' },
  { is_provisionsfrei: true, title: 'Wohnung zzgl. Provision' },
  { maklerprovision_pct: 0, description: 'Verkauf ist provisionspflichtig.' },
])('excludes missing, generic or conflicting evidence %j', row => {
  expect(isCommissionFree(row)).toBe(false);
});

test('a zero at the end of a long numeric string is not a zero rate', () => {
  expect(isCommissionFree({ description: '9'.repeat(65000) + '0 % Provision' })).toBe(false);
});
