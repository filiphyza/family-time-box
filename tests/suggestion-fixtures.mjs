/** Every photo looks the same to them, and has this many faces: the first one always of the same person. */
export async function fakeWorkers(page, faces = 1) {
  await page.addInitScript(faces => {
    const NativeWorker = window.Worker;
    window.Worker = class {
      constructor(url, options) {
        this.scene = String(url).includes('sceneEmbedding.worker');
        this.face = String(url).includes('faceRecognition.worker');
        if (!this.scene && !this.face) return new NativeWorker(url, options);
      }
      postMessage({ image }) {
        image.close();
        setTimeout(() => {
          if (this.stopped) return;
          this.onmessage?.({ data: this.scene ? { type: 'result', descriptor: {
            embedding: Array.from({ length: 1024 }, (_, index) => Number(index === 0)),
            gray: Array.from({ length: 256 }, (_, index) => index % 2 ? 1 : -1),
            mean: 128, deviation: 50, saturation: 0.1, aspect: 1.5,
          } } : { type: 'result', faces: Array.from({ length: faces }, (_, face) => ({
            id: face ? `face-${face}` : 'matched-face', x: 10 + face * 40, y: 20, width: 20, height: 30, confidence: 0.99,
            embedding: Array.from({ length: 128 }, (_, index) => Number(index === face)),
          })) } });
        }, 20);
      }
      terminate() { this.stopped = true; }
    };
  }, faces);
}

/** The photo records as they are stored, once every save is done. */
export async function stored(page) {
  return page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    const read = storageService.writeQueue.then(async () => {
    if (storageService.getSettings().storageType === 'filesystem') {
      const archive = await (await navigator.storage.getDirectory()).getDirectoryHandle('automatic-suggestions-test');
      return JSON.parse(await (await (await archive.getFileHandle('ancestry_db.json')).getFile()).text());
    }
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('ancestry-lens-archive', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result, transaction = db.transaction('photos', 'readonly');
        const records = transaction.objectStore('photos').getAll();
        transaction.oncomplete = () => { db.close(); resolve(records.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      };
    });
    });
    storageService.writeQueue = read.then(() => {}, () => {});
    return read;
  });
}
