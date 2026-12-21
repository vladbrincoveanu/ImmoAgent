import type { Db } from 'mongodb';
import { isPhotoUrl, listingPhoto, detailPhotos, photoGallery } from './listing-photo';

describe('listing photos', () => {
  it.each([undefined, null, '', '   ', 'photos/key.jpg', 'javascript:alert(1)', '//host/x.jpg', {}, 42])(
    'rejects unusable sources like %p', value => expect(isPhotoUrl(value)).toBe(false),
  );

  it('ignores the publisher logo used for listings without a photo', () => {
    expect(isPhotoUrl('https://mygewo.at/assetversion-751132/img/layout/og-image.png')).toBe(false);
  });

  it('skips the shared provider banner and tries each distinct listing image once', () => {
    const banner = 'https://mygewo.at/data/pub/prospect/img/interessentenweb_slider_1.png';
    expect(detailPhotos({ image_url: banner, minio_image_path: '/flat.jpg' })).toEqual(['/flat.jpg']);
    expect(detailPhotos({ image_url: '/flat.jpg', minio_image_path: '/flat.jpg' })).toEqual(['/flat.jpg']);
  });

  it('uses the original URL or a public image path if available', () => {
    expect(listingPhoto({ image_url: 'https://photos.example/flat.webp?size=lg', minio_image_path: '/other.png' }))
      .toBe('https://photos.example/flat.webp?size=lg');
    expect(listingPhoto({ image_url: ' ', minio_image_path: '/photos/flat.jpg' })).toBe('/photos/flat.jpg');
    expect(listingPhoto({ minio_image_path: 'bucket/key.jpg' })).toBeNull();
  });
});

it.each([
  'https://mygewo.at/assets/social-image-DJJ02g5s.png?v=2',
  'https://www.nhg.at/wp-content/themes/nhg/images/ico-profile.svg',
])('uses a property image in preference to generic artwork at %s', image_url => {
  expect(detailPhotos({ image_url })).toEqual([]);
  expect(detailPhotos({ image_url, minio_image_path: '/property.jpg' })).toEqual(['/property.jpg']);
  expect(detailPhotos({ image_url: 'https://other.example/assets/social-image-flat.png' })).toHaveLength(1);
});

it('borrows the full gallery from a sister paper only for Salzburger Nachrichten', async () => {
  const findOne = jest.fn().mockResolvedValue({ photos: ['https://cmcdn.de/a;', 'javascript:alert(1)'] });
  const db = { collection: () => ({ findOne }) } as unknown as Db;
  expect(await photoGallery(db, 'https://immo.sn.at/immobilien/helle-wohnung-HB7PYR')).toEqual(['https://cmcdn.de/a;']);
  expect(findOne).toHaveBeenLastCalledWith({ _id: { $in: [
    'https://immobilien.nachrichten.at/immobilien/helle-wohnung-HB7PYR',
    'https://immobilien.tips.at/immobilien/helle-wohnung-HB7PYR',
  ] } });
  await photoGallery(db, 'https://www.findmyhome.at/5378701');
  expect(findOne).toHaveBeenLastCalledWith({ _id: { $in: ['https://www.findmyhome.at/5378701'] } });
});
