/** Photos a buyer adds to a favourite. They stay in this browser: nothing here sends them anywhere. */
export type HomePhoto = { key: number; home: string; image: Blob };

const longest = 1600;

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('immo-favourite-photos', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('photos', { keyPath: 'key', autoIncrement: true }).createIndex('home', 'home');
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(request.error ?? new Error('Photo storage is blocked'));
  });
}

/** Run one transaction. It counts as done only when the browser has written it. */
async function run<T>(mode: IDBTransactionMode, work: (photos: IDBObjectStore) => IDBRequest<T> | void) {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = db.transaction('photos', mode);
      const request = work(transaction.objectStore('photos'));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

export const homePhotos = async (home: string) =>
  (await run('readonly', photos => photos.index('home').getAll(home)) ?? []) as HomePhoto[];

export const removePhoto = (key: number) => run('readwrite', photos => photos.delete(key));

export const removePhotos = (home: string) => run('readwrite', photos => {
  const found = photos.index('home').openCursor(home);
  found.onsuccess = () => {
    found.result?.delete();
    found.result?.continue();
  };
});

/** Redrawing the picture drops its metadata, such as where a phone took it, and keeps the file small. */
async function redraw(file: File) {
  const picture = await createImageBitmap(file);
  const scale = Math.min(1, longest / Math.max(picture.width, picture.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff'; // A transparent floor plan would otherwise turn black.
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Unreadable picture')), 'image/jpeg', .85));
}

/** Saves every picture it can read and returns the names of the others. */
export async function addPhotos(home: string, files: File[]) {
  const unreadable: string[] = [];
  for (const file of files) {
    const image = await redraw(file).catch(() => null);
    if (image) await run('readwrite', photos => photos.add({ home, image }));
    else unreadable.push(file.name);
  }
  return unreadable;
}
