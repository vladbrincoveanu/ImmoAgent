// The same rule is used by Mongo before pagination and by the browser.
// A MinIO object key alone isn't a URL the browser can display.
// MyGEWO also publishes the same site-wide social preview on photo-less offers.
const photoUrl = /^(?!https?:\/\/(?:www\.)?mygewo\.at\/[^\s]*\/img\/layout\/og-image\.png(?:[?#]|$))(?:https?:\/\/[^/\s]+\/|\/(?!\/))\S+$/i;

export const PHOTO_QUERY = {
  $or: [{ image_url: photoUrl }, { minio_image_path: photoUrl }],
};

export function isPhotoUrl(value: unknown): value is string {
  return typeof value === 'string' && photoUrl.test(value);
}

function photoCandidates(row: Record<string, unknown>) {
  return [row.image_url, row.minio_image_path].filter(isPhotoUrl);
}

export function listingPhoto(row: Record<string, unknown>): string | null {
  return photoCandidates(row)[0] ?? null;
}

// A detail page can fall back to an aerial view. Skip the shared Sozialbau
// slideshow here without changing which listings qualify for the search feed.
export function detailPhotos(row: Record<string, unknown>): string[] {
  return [...new Set(photoCandidates(row))]
    .filter(src => !/\/interessentenweb_slider_\d+\.png(?:[?#]|$)/i.test(src));
}
