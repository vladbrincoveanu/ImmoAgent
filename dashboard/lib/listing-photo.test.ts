import { isPhotoUrl, listingPhoto } from './listing-photo';

describe('listing photos', () => {
  it.each([undefined, null, '', '   ', 'photos/key.jpg', 'javascript:alert(1)', '//host/x.jpg', {}, 42])(
    'rejects unusable sources like %p', value => expect(isPhotoUrl(value)).toBe(false),
  );

  it('ignores the publisher logo used for listings without a photo', () => {
    expect(isPhotoUrl('https://mygewo.at/assetversion-751132/img/layout/og-image.png')).toBe(false);
  });

  it('uses the original URL or a public image path if available', () => {
    expect(listingPhoto({ image_url: 'https://photos.example/flat.webp?size=lg', minio_image_path: '/other.png' }))
      .toBe('https://photos.example/flat.webp?size=lg');
    expect(listingPhoto({ image_url: ' ', minio_image_path: '/photos/flat.jpg' })).toBe('/photos/flat.jpg');
    expect(listingPhoto({ minio_image_path: 'bucket/key.jpg' })).toBeNull();
  });
});
