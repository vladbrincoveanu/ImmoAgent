export const offerActions = ['subscribe', 'explore', 'waitlist'] as const;
export type OfferAction = typeof offerActions[number];
export type OfferCounts = { viewers: number; clickers: number };
export type OfferDay = { day: string } & Record<'all' | OfferAction, OfferCounts>;
