/** Shown with an ad's own facts while its linked ads and district cannot be compared. */
export function RankingNotice() {
  return <p role="status" data-testid="ranking-pending" className="my-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
    <strong>Rankings are being prepared.</strong> These facts come from this ad only. Another ad for the same home may
    disclose a tenancy or a different price. The score, price comparison and first sighting will return later.
  </p>;
}
