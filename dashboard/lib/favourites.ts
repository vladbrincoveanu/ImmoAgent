import type { PriceSource } from './property-prices';

export const favouriteLimit = 100;
export const photoLimit = 12;

/** Houses and homes outside Vienna have no page here, so the address of their ad is their ID. */
export const isAdUrl = (id: string) => id.startsWith('https://');

export const phases = ['Contact', 'Exposé', 'Viewing', 'Offer', 'Negotiation', 'Financing', 'Deal'] as const;

type StepInfo = {
  label: string; phase?: typeof phases[number]; next: string;
  /** What usually follows. The buyer records each step; nothing happens by itself. */
  then: string[]; amount?: true; future?: true;
};
const step = <T extends Record<string, StepInfo>>(all: T) => all as Record<keyof T, StepInfo>;
export const steps = step({
  emailed: { label: 'Email sent to agent', phase: 'Contact', next: 'Ask for the exposé, then arrange a viewing.', then: ['expose_requested', 'viewing'] },
  called: { label: 'Agent called', phase: 'Contact', next: 'Ask for the exposé, then arrange a viewing.', then: ['expose_requested', 'viewing'] },
  expose_needed: { label: 'Exposé needed', phase: 'Exposé', next: 'Ask the agent for the exposé.', then: ['expose_requested'] },
  expose_requested: { label: 'Exposé requested', phase: 'Exposé', next: 'Wait for the exposé. Record it when it arrives.', then: ['expose_received'] },
  expose_received: { label: 'Exposé received', phase: 'Exposé', next: 'Copy the facts you need below, then arrange a viewing.', then: ['viewing'] },
  viewing: { label: 'Viewing arranged', phase: 'Viewing', next: 'Record your visit afterwards.', then: ['visited'], future: true },
  visited: { label: 'Visited', phase: 'Viewing', next: 'Decide whether to make an offer. A signed offer can be binding, so check your financing first.', then: ['offer', 'dropped'] },
  offer: { label: 'Offer made', phase: 'Offer', next: 'Wait for the seller’s answer and record it.', then: ['negotiating', 'accepted', 'declined'], amount: true },
  negotiating: { label: 'Negotiating', phase: 'Negotiation', next: 'Record the outcome when you have it.', then: ['accepted', 'declined'], amount: true },
  accepted: { label: 'Offer accepted', phase: 'Negotiation', next: 'Apply for the loan, or record the contract if you pay in cash.', then: ['financing', 'signed'], amount: true },
  declined: { label: 'Offer declined', phase: 'Negotiation', next: 'Make another offer or stop here.', then: ['offer', 'dropped'] },
  financing: { label: 'In financing', phase: 'Financing', next: 'Record the bank’s answer.', then: ['approved', 'refused'] },
  approved: { label: 'Financing approved', phase: 'Financing', next: 'Have a notary or lawyer prepare the contract.', then: ['signed'] },
  refused: { label: 'Financing declined', phase: 'Financing', next: 'Ask another bank or stop here.', then: ['financing', 'dropped'] },
  signed: { label: 'Contract signed', phase: 'Deal', next: 'The purchase is on its way. Congratulations!', then: [], amount: true },
  dropped: { label: 'Not pursuing', next: 'You can record another step to pick it up again.', then: [] },
});
export type StepKind = keyof typeof steps;
export const stepKinds = Object.keys(steps) as [StepKind, ...StepKind[]];
export const firstStep = { next: 'Contact the agent through the original ad.', then: ['emailed', 'called'] as StepKind[] };

/** Days are YYYY-MM-DD in Vienna. `on` is when it happens and `at` is when the buyer recorded it. */
export type Step = { key: string; kind: StepKind; on: string; at: string; amount?: number };

export const sources = { expose: 'Exposé', agent: 'Agent', viewing: 'Viewing', own: 'My own check' } as const;
export type DetailSource = keyof typeof sources;
export const detailKeys = ['address', 'price', 'energy_class', 'heating', 'area', 'monthly'] as const;
export type DetailKey = typeof detailKeys[number];
export const details: Record<DetailKey, { label: string; unit?: string }> = {
  address: { label: 'Address' }, price: { label: 'Price', unit: '€' }, energy_class: { label: 'Energy class' },
  heating: { label: 'Heating demand', unit: 'kWh/m²a' }, area: { label: 'Living area', unit: 'm²' }, monthly: { label: 'Monthly costs', unit: '€' },
};
export const energyClasses = ['A++', 'A+', 'A', 'B', 'C', 'D', 'E', 'F', 'G'] as const;
/** A fact the buyer copied from somewhere. It never changes the ad, its score or its estimate. */
export type Detail = { value: string | number; source: DetailSource; ref?: string; on: string };

export type Track = { steps: Step[]; details: Partial<Record<DetailKey, Detail>> };
export const noTrack: Track = { steps: [], details: {} };
/** One change at a time, so a page left open elsewhere cannot overwrite what was recorded since. */
export type Edit = { step: Step } | { undo: string } | { fact: DetailKey; detail: Detail | null };
export function applyEdit({ steps, details }: Track, edit: Edit): Track {
  if ('step' in edit) return { steps: [...steps, edit.step], details };
  if ('undo' in edit) return { steps: steps.filter(step => step.key !== edit.undo), details };
  const { [edit.fact]: _, ...rest } = details;
  return { steps, details: edit.detail ? { ...rest, [edit.fact]: edit.detail } : rest };
}
export const stepLimit = 50;
export const isEmpty = (track?: Track) => !track?.steps.length && !Object.keys(track?.details ?? {}).length;

export type SavedHome = { id: string; since?: number; muted?: boolean; tracked?: boolean };
export type FavouriteState = { homes: SavedHome[]; emails: boolean; mail: boolean };

const viennaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna' });
export const today = (now = Date.now()) => viennaDay.format(now);

/** Oldest first. A viewing planned for next week counts from the day it was arranged. */
export function timeline(track: Track) {
  const when = ({ on, at }: Step) => on < at ? on : at;
  return track.steps.toSorted((a, b) => when(a).localeCompare(when(b)));
}

/** The ask when the home was saved and the ask now, or null when it has not changed or nobody knows. */
export function priceSince(offers: PriceSource[] | undefined, since?: number) {
  const asks = offers?.[0]?.asks;
  const now = asks?.at(-1)?.price;
  if (!asks || !now || !since) return null;
  const i = asks.findLastIndex((ask, i) => ask.at == null ? i === 0 : ask.at <= since);
  if (asks[i + 1]?.at === null) return null; // Nobody knows whether this change came before or after.
  const then = asks[i]?.price;
  return then && then !== now ? { then, now } : null;
}
