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

export function listingPhoto(row: Record<string, unknown>): string | null {
  for (const value of [row.image_url, row.minio_image_path]) {
    if (isPhotoUrl(value)) return value;
  }
  return null;
}
