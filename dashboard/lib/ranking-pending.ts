export const PENDING_CODE = 'ranking_pending';

/** This version of the site has no ranking that it can read. */
export class RankingPending extends Error {
  constructor(options?: ErrorOptions) {
    super('Rankings are being prepared. Please try again later.', options);
  }
}

export function pendingResponse() {
  return Response.json({ error: new RankingPending().message, code: PENDING_CODE },
    { status: 503, headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', 'Retry-After': '600' } });
}

export async function isPending(response: Response) {
  return response.status === 503 && (await response.json().catch(() => null))?.code === PENDING_CODE;
}
