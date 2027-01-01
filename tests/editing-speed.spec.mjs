import { test, expect } from '@playwright/test';

const MODEL = 'sface-2021dec-0ba9fbfa-yunet5-v1';

test('faces are matched again only when an answer may be different', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async MODEL => {
    const { ArchiveFaceMatcher } = await import('/utils/recognizedFaces.ts');
    const vector = (a, b) => { const norm = Math.hypot(a, b); return [a / norm, b / norm, ...Array(126).fill(0)]; };
    const photo = (id, embedding, more = {}) => ({ id, dateOfPhoto: '1960', description: '', people: [], faceTags: [], ...more,
      faceRecognition: { modelId: MODEL, faces: [{ id: 'f', x: 10, y: 10, width: 20, height: 20, confidence: 0.9, embedding }] } });
    const tag = name => ({ people: [name], faceTags: [{ id: name, name, x: 20, y: 20 }] });
    const people = [{ id: 'anna', name: 'Anna', birthDate: '1950' }];
    const matcher = new ArchiveFaceMatcher(MODEL), steps = {};
    let photos = [photo('tagged', vector(1, 0), tag('Anna')), photo('unknown', vector(1, 0.2)), photo('other', vector(0, 1))];
    const step = async (name, next, tree = people) => {
      const before = matcher.version;
      photos = next;
      await matcher.update(photos, tree, async () => {}, () => false);
      const unknown = photos.find(item => item.id === 'unknown'), found = matcher.suggest(unknown);
      steps[name] = { changed: matcher.version !== before, names: found.map(item => item.person.name), kept: matcher.suggest(unknown) === found };
    };
    const change = (id, more) => photos.map(item => item.id === id ? { ...item, ...more } : item);
    await step('first', photos);
    await step('nothing', [...photos]);
    await step('caption of a tagged photo', change('tagged', { description: 'Typed' }));
    await step('caption of this photo', change('unknown', { description: 'Typed' }));
    await step('renamed', change('tagged', tag('Eva')));
    await step('back', change('tagged', tag('Anna')));
    await step('not born yet', [...photos], [{ ...people[0], birthDate: '1970' }]);
    await step('born again', [...photos]);
    await step('tag removed', change('tagged', { people: [], faceTags: [] }));
    await step('tagged again', change('tagged', tag('Anna')));
    await step('rejected here', change('unknown', { rejectedFaces: [{ x: 20, y: 20, name: 'Anna' }] }));
    await step('new photo', [...photos.filter(item => item.id !== 'unknown'), photo('unknown', vector(1, 0.1))]);
    // Not alike enough on its own, but it is within one series.
    await step('less alike', change('unknown', photo('unknown', vector(1, 1.9))));
    await step('one in the series', change('unknown', { series: { id: 's', name: 'S' } }));
    await step('both in the series', change('tagged', { series: { id: 's', name: 'S' } }));
    return steps;
  }, MODEL);
  const names = Object.fromEntries(Object.entries(result).map(([step, { names }]) => [step, names.join()]));
  expect(names).toEqual({ first: 'Anna', nothing: 'Anna', 'caption of a tagged photo': 'Anna', 'caption of this photo': 'Anna', renamed: 'Eva', back: 'Anna', 'not born yet': '',
    'born again': 'Anna', 'tag removed': '', 'tagged again': 'Anna', 'rejected here': '', 'new photo': 'Anna', 'less alike': '', 'one in the series': '', 'both in the series': 'Anna' });
  for (const step of ['nothing', 'caption of a tagged photo', 'caption of this photo']) expect(result[step].changed, step).toBe(false);
  for (const step of ['first', 'renamed', 'not born yet', 'tag removed', 'new photo', 'both in the series']) expect(result[step].changed, step).toBe(true);
  expect(Object.values(result).every(({ kept }) => kept)).toBe(true);
});

test('until the scan has arrived, the editor shows the small picture in its place, also for the next photo', async ({ page }) => {
  let release; const released = new Promise(resolve => { release = resolve; });
  let hold = false;
  await page.goto('/');
  const pictures = await page.evaluate(() => ['#a04030', '#3040a0'].map(color => [1500, 300].map(width => {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = width * 2 / 3;
    const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, width, width);
    return canvas.toDataURL('image/png');
  })));
  await page.route('**/slow-scan-*.png', async route => {
    if (hold) await released;
    await route.fulfill({ contentType: 'image/png', body: Buffer.from(pictures[Number(/scan-(\d)/.exec(route.request().url())[1])][0].split(',')[1], 'base64') });
  });
  await page.evaluate(async pictures => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    for (const index of [0, 1]) await storageService.savePhoto({ id: `p${index}`, fileName: `p${index}.png`, originalUrl: `/slow-scan-${index}.png`, thumbnailUrl: pictures[index][1], thumbnailSource: 'original',
      uploadDate: 2 - index, description: `Photo ${index}`, dateOfPhoto: '', people: ['Anna'], tags: [], faceTags: [{ id: 't', name: 'Anna', x: 50, y: 50 }], isRestoring: false });
  }, pictures);
  hold = true;
  await page.goto('/');
  await page.locator('[data-photo="p0"]').click();
  const editor = page.getByRole('dialog', { name: 'Photo Details', exact: true }), standIn = editor.getByTestId('photo-stand-in');
  await expect(standIn).toHaveAttribute('src', pictures[0][1]);
  const waiting = await standIn.boundingBox();
  expect(waiting.width).toBeGreaterThan(500); // as large as the scan will be
  await expect(editor.getByRole('button', { name: /Show name: Anna/ })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(standIn).toHaveAttribute('src', pictures[1][1]);
  release();
  await expect(standIn).toHaveCount(0);
  const main = editor.getByRole('img', { name: 'Main view', exact: true });
  await expect(main).toHaveAttribute('src', '/slow-scan-1.png');
  await expect(main).toBeVisible();
  const arrived = await main.boundingBox();
  for (const side of ['x', 'y', 'width', 'height']) expect(Math.abs(arrived[side] - waiting[side])).toBeLessThan(2);
});
