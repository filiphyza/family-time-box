/** Paints a "photograph" of a few people in a garden, as a scan of it would look: nobody real. `size`: width in pixels.
 *  `part`: only this part of the print, in percent. `smile`: 1 to -1. `stain`: a stain covers so much of its lower part, in percent. Returns the picture and where the faces are on it, in percent. */
export const paintPhoto = (page, options = {}) => page.evaluate(({ size = 900, people = 4, part = { x: 0, y: 0, width: 100, height: 100 }, smile = 1, warm = true, seed = 1, stain = 0 }) => {
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const W = 900, H = 620, scale = size / (W * part.width / 100);
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: Math.round(H * part.height / 100 * scale) }), context = canvas.getContext('2d');
  context.scale(scale, scale);
  context.translate(-part.x / 100 * W, -part.y / 100 * H);
  const tone = light => warm ? `rgb(${light},${Math.round(light * 0.92)},${Math.round(light * 0.78)})` : `rgb(${light},${light},${light})`;
  const fill = (light, draw) => { context.fillStyle = tone(light); context.beginPath(); draw(); context.fill(); };
  const sky = context.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, tone(225)); sky.addColorStop(0.55, tone(190)); sky.addColorStop(0.56, tone(120)); sky.addColorStop(1, tone(80));
  context.fillStyle = sky; context.fillRect(0, 0, W, H);
  for (let tree = 0; tree < 9; tree++) { const x = random() * W; fill(70 + random() * 50, () => context.ellipse(x, 230 + random() * 60, 50 + random() * 50, 90 + random() * 60, 0, 0, 7)); }
  fill(165, () => context.rect(560, 150, 270, 200)); fill(95, () => { context.moveTo(540, 155); context.lineTo(695, 60); context.lineTo(850, 155); }); fill(60, () => context.rect(610, 205, 50, 60));
  const faces = [];
  for (let person = 0; person < people; person++) {
    const x = W * (person + 0.75) / (people + 0.5) + (random() - 0.5) * 30, r = 34 + random() * 12, y = 270 + random() * 50, coat = 40 + random() * 130;
    fill(coat, () => { context.moveTo(x - r * 0.5, y + r); context.quadraticCurveTo(x - r * 2.3, y + r * 1.5, x - r * 2, H); context.lineTo(x + r * 2, H); context.quadraticCurveTo(x + r * 2.3, y + r * 1.5, x + r * 0.5, y + r); });
    fill(180, () => context.rect(x - r * 0.35, y + r * 0.6, r * 0.7, r * 0.8));
    fill(45 + random() * 60, () => context.ellipse(x, y - r * 0.25, r * 1.02, r * 1.15, 0, 0, 7));
    fill(205, () => context.ellipse(x, y + r * 0.1, r * 0.82, r * 1.02, 0, 0, 7));
    for (const side of [-1, 1]) { fill(50, () => context.ellipse(x + side * r * 0.32, y - r * 0.05, r * 0.09, r * 0.07, 0, 0, 7)); fill(90, () => context.rect(x + side * r * 0.32 - r * 0.16, y - r * 0.28, r * 0.32, r * 0.05)); }
    context.strokeStyle = tone(95); context.lineWidth = r * 0.07;
    context.beginPath(); context.moveTo(x, y); context.lineTo(x - r * 0.08, y + r * 0.3); context.lineTo(x + r * 0.08, y + r * 0.3); context.stroke();
    context.beginPath(); context.moveTo(x - r * 0.3, y + r * 0.6); context.quadraticCurveTo(x, y + r * (0.6 + 0.25 * smile), x + r * 0.3, y + r * 0.6); context.stroke();
    const place = (value, from, length, whole) => (value / whole * 100 - from) / length * 100;
    faces.push({ id: `face-${person}`, x: place(x - r, part.x, part.width, W), y: place(y - r, part.y, part.height, H), width: 2 * r / W * 1e4 / part.width, height: 2.2 * r / H * 1e4 / part.height, confidence: 0.95, embedding: [1] });
  }
  for (let grain = 0; grain < 9000; grain++) { context.fillStyle = `rgba(${random() < 0.5 ? '0,0,0' : '255,255,255'},.07)`; context.fillRect(random() * W, random() * H, 2, 2); }
  if (stain) { context.resetTransform(); context.fillStyle = tone(238); context.fillRect(0, canvas.height * (1 - stain / 100), size, canvas.height); }
  return { url: canvas.toDataURL('image/jpeg', 0.85), faces };
}, options);

/** What the second scan of a print shows of it, in these tests. */
export const PART = { x: 6, y: 8, width: 88, height: 86 };

/** Saves photos in the archive of this browser, as if the background check had found `matches`: { id: { otherId: similarity } }. Without `matches` nothing was checked yet. A `faceRecognition` is kept. `folder`: in a folder instead. */
export const savePainted = (page, photos, matches, language = 'en', folder = false) => page.evaluate(async ({ photos, matches, language, frame, folder }) => {
  const { storageService } = await import('/services/storageService.ts'), { DUPLICATE_VERSION } = await import('/utils/duplicateSearch.ts');
  storageService.saveSettings({ language, storageType: folder ? 'filesystem' : 'local' });
  if (folder) {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('painted', { create: true });
    window.showDirectoryPicker = async () => directory;
    if (!await storageService.connectFileSystem()) throw new Error('Test archive unavailable');
  }
  const saved = new Map(); // a new photo gets its revision when it is saved
  for (const { faceRecognition, ...photo } of photos) {
    const stored = await storageService.savePhoto({ people: [], tags: [], faceTags: [], dateOfPhoto: '', description: '', isRestoring: false, ...photo });
    saved.set(photo.id, stored);
    if (faceRecognition) await storageService.saveFaceRecognition(stored, faceRecognition);
  }
  if (matches) for (const [id, stored] of saved) await storageService.saveDuplicateCheck(stored, { version: DUPLICATE_VERSION, originalRevision: stored.originalRevision, copy: { width: 1, height: 1, data: 'AA==' },
    matches: Object.entries(matches[id] ?? {}).map(([photoId, similarity]) => ({ photoId, similarity, originalRevision: saved.get(photoId).originalRevision, outer: 'first', frame })) });
}, { photos, matches, language, frame: PART, folder });
