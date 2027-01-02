import { applyEdit, firstStep, noTrack, phases, priceSince, stepKinds, steps, timeline, type Step } from './favourites';

const offer = (...asks: [number | null, number | null][]) => [{ source: 'willhaben', url: null, checked: null, archived: false,
  asks: asks.map(([at, price]) => ({ at, price })) }];

it('compares the ask on the day a home was saved with the ask now', () => {
  const asks = offer([100, 400000], [200, 380000], [300, 390000]);
  expect(priceSince(asks, 150)).toEqual({ then: 400000, now: 390000 });
  expect(priceSince(asks, 250)).toEqual({ then: 380000, now: 390000 });
  expect(priceSince(asks, 300)).toBeNull(); // Saved after the last change.
  expect(priceSince(asks)).toBeNull(); // Saved before we kept the date.
  expect(priceSince(offer([null, 400000], [200, 380000]), 100)).toEqual({ then: 400000, now: 380000 });
  expect(priceSince(offer([100, 400000], [null, 390000]), 200)).toBeNull(); // The change has no date.
  expect(priceSince(offer([100, 400000], [200, null]), 150)).toBeNull(); // Now on request.
  expect(priceSince([], 100)).toBeNull();
});

it('orders steps by day, and counts a planned viewing from the day it was arranged', () => {
  const step = (kind: Step['kind'], on: string, at = on): Step => ({ key: kind + on, kind, on, at });
  const viewing = step('viewing', '2027-01-20', '2027-01-05');
  const steps = [viewing, step('offer', '2027-01-08'), step('emailed', '2027-01-01', '2027-01-09')];
  expect(timeline({ steps, details: {} }).map(({ kind }) => kind)).toEqual(['emailed', 'viewing', 'offer']);
  // Two steps on one day keep the order in which they were recorded.
  expect(timeline({ steps: [step('offer', '2027-01-08'), step('declined', '2027-01-08')], details: {} }).at(-1)!.kind).toBe('declined');
});

it('changes one record at a time', () => {
  const step: Step = { key: 'a', kind: 'called', on: '2027-01-01', at: '2027-01-01' };
  const detail = { value: 395000, source: 'agent', on: '2027-01-02' } as const;
  const both = applyEdit(applyEdit(noTrack, { step }), { fact: 'price', detail });
  expect(both).toEqual({ steps: [step], details: { price: detail } });
  expect(applyEdit(applyEdit(both, { undo: 'a' }), { fact: 'price', detail: null })).toEqual(noTrack);
  expect(noTrack).toEqual({ steps: [], details: {} });
});

it('suggests only known steps and covers every phase of the journey', () => {
  for (const kind of [...firstStep.then, ...stepKinds.flatMap(kind => steps[kind].then)]) expect(stepKinds).toContain(kind);
  expect(new Set(stepKinds.map(kind => steps[kind].phase))).toEqual(new Set([...phases, undefined]));
});
