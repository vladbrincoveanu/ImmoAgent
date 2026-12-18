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

// Some providers reuse a slideshow, share graphic or account icon across
// unrelated flats. Prefer an actual listing image on surfaces with a fallback.
export function detailPhotos(row: Record<string, unknown>): string[] {
  return [...new Set(photoCandidates(row))]
    .filter(src => !/\/interessentenweb_slider_\d+\.png(?:[?#]|$)/i.test(src)
      && !/^https?:\/\/(?:www\.)?mygewo\.at\/assets\/social-image-[\w-]+\.png(?:[?#]|$)/i.test(src)
      && !/^https?:\/\/(?:www\.)?nhg\.at\/wp-content\/themes\/nhg\/images\/ico-profile\.svg(?:[?#]|$)/i.test(src));
}
