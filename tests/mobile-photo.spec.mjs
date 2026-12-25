import { test, expect } from '@playwright/test';

const faces = [
  { id: 'face-1', x: 15, y: 20, width: 10, height: 15, confidence: 0.95 },
  { id: 'face-2', x: 60, y: 20, width: 10, height: 15, confidence: 0.9 },
];

/** Three landscape photos; the middle one has a named person, a suggested one and a restored version. */
async function seed(page) {
  await page.addInitScript(faces => {
    const NativeWorker = window.Worker;
    window.Worker = class {
      constructor(url, options) { if (!String(url).includes('faceDetection.worker')) return new NativeWorker(url, options); }
      postMessage(message) { message.image.close(); setTimeout(() => this.onmessage?.({ data: { type: 'result', faces } }), 30); }
      terminate() {}
    };
  }, faces);
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local', slideSeconds: 1 });
    const canvas = document.createElement('canvas');
    canvas.width = 1500; canvas.height = 1000;
    const context = canvas.getContext('2d');
    const people = Array.from({ length: 30 }, (_, index) => `Person ${String(index + 1).padStart(2, '0')}`);
    for (let index = 1; index <= 3; index++) {
      context.fillStyle = ['#695c43', '#436950', '#435469'][index - 1];
      context.fillRect(0, 0, 1500, 1000);
      context.fillStyle = '#d8b48c';
      for (const x of [300, 975]) { context.beginPath(); context.arc(x, 275, 75, 0, 7); context.fill(); }
      await storageService.savePhoto({
        id: `phone-${index}`, fileName: `phone-${index}.png`, originalUrl: canvas.toDataURL('image/jpeg'), uploadDate: index, dateOfPhoto: String(1960 + index),
        description: `Memory ${index}`, location: 'Senica', tags: [], isRestoring: false, people: index === 1 ? people : index === 2 ? ['Anna', 'Peter'] : [],
        ...(index === 2 ? { restoredUrl: canvas.toDataURL('image/png') } : {}),
        faceTags: index === 2 ? [{ id: 'anna', name: 'Anna', x: 40, y: 50 }, { id: 'peter', name: 'Peter', x: 97, y: 95, aiSuggested: true }] : [],
      });
    }
  });
  await page.reload();
}

const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const viewer = page => page.getByRole('dialog', { name: 'Photo viewer', exact: true });
const stage = page => page.getByTestId('photo-stage');
const picture = page => stage(page).locator('img').first();
const position = page => page.getByLabel('Photo position', { exact: true });
const box = async locator => { const { x, y, width, height } = await locator.boundingBox(); return { x, y, width, height, right: x + width, bottom: y + height }; };
const open = (page, index) => page.getByRole('img', { name: `Memory ${index}`, exact: true }).click();
const view = page => page.getByRole('switch', { name: 'Edit mode', exact: true }).setChecked(false);
const shot = (page, name) => process.env.SHOTS ? page.waitForTimeout(700).then(() => page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })) : undefined;

async function touches(page, ...steps) {
  const client = await page.context().newCDPSession(page);
  for (const [type, points] of steps) if (type === 'rest') await page.waitForTimeout(150); else await client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  await client.detach();
}
async function drag(page, from, by) {
  const end = [from[0] + by[0], from[1] + by[1]];
  // The finger rests before it lifts: Chromium swallows the first tap after a synthetic fling, on any page.
  await touches(page, ['touchStart', [from]], ...[1, 2, 3, 4, 5].map(step => ['touchMove', [[from[0] + by[0] * step / 5, from[1] + by[1] * step / 5]]]), ['rest'], ['touchMove', [end]], ['rest'], ['touchEnd', []]);
}
async function pinch(page, [x, y], start, end, vertical = false) {
  const pair = spread => vertical ? [[x, y - spread], [x, y + spread]] : [[x - spread, y], [x + spread, y]];
  await touches(page, ['touchStart', [pair(start)[0]]], ['touchStart', pair(start)], ...[1, 2, 3, 4, 5, 6].map(step => ['touchMove', pair(start + (end - start) * step / 6)]), ['touchEnd', []]);
}
const middle = async locator => { const area = await box(locator); return [area.x + area.width / 2, area.y + area.height / 2]; };
const appZoom = page => page.evaluate(() => window.visualViewport.scale);

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('naming faces: the photo fills the screen, nothing covers it, and the list of people stays on screen', async ({ page }) => {
    await seed(page);
    await open(page, 2);
    await shot(page, 'phone-editor');
    // The tools have their own place below the photo.
    const tools = editor(page).getByRole('button', { name: 'Tag People', exact: true });
    expect((await box(picture(page))).bottom).toBeLessThanOrEqual((await box(tools)).y);
    await tools.tap();
    await expect(editor(page).getByRole('button', { name: /^Detected face \d$/ })).toHaveCount(2);
    await shot(page, 'phone-tagging');
    const area = await box(stage(page));
    expect(area.height).toBeGreaterThan(650);
    const status = editor(page).getByRole('status').filter({ hasText: 'Faces to name: 2' });
    expect((await box(status)).bottom).toBeLessThanOrEqual(area.y);
    expect((await box(tools)).y).toBeGreaterThanOrEqual(area.bottom);
    await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toBeHidden();

    // With the keyboard out only the upper part of the screen is free.
    await page.evaluate(() => { Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => 430 }); window.visualViewport.dispatchEvent(new Event('resize')); });
    await editor(page).getByRole('button', { name: 'Detected face 2', exact: true }).tap();
    const panel = page.getByTestId('name-face');
    await expect(panel).toBeVisible();
    await shot(page, 'phone-naming');
    const list = panel.getByRole('listbox');
    for (const part of [panel, panel.getByRole('combobox'), list]) {
      const edge = await box(part);
      expect(edge.y).toBeGreaterThanOrEqual(0);
      expect(edge.bottom).toBeLessThanOrEqual(431);
      expect(edge.x).toBeGreaterThanOrEqual(0);
      expect(edge.right).toBeLessThanOrEqual(390);
    }
    expect((await box(list)).height).toBeGreaterThan(150);
    await panel.getByRole('combobox').fill('person 30');
    await panel.getByRole('option', { name: 'Person 30', exact: true }).tap();
    await expect(panel).toHaveCount(0);
    await expect(editor(page).getByRole('button', { name: /^Detected face \d$/ })).toHaveCount(1);

    // Naming goes on with the next photo, and Done brings the details back.
    await drag(page, await middle(stage(page)), [-180, 0]);
    await expect(position(page)).toHaveText('3 / 3');
    await expect(tools).toHaveAttribute('aria-pressed', 'true');
    await editor(page).getByRole('button', { name: 'Done', exact: true }).tap();
    await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Memory 3');
  });

  test('existing tags are dots that show one name when tapped and do not block naming beside them', async ({ page }) => {
    await seed(page);
    await open(page, 2);
    const anna = editor(page).getByRole('button', { name: 'Show name: Anna', exact: true }), peter = editor(page).getByRole('button', { name: 'Show name: Peter', exact: true });
    const removeAnna = editor(page).getByRole('button', { name: 'Remove face tag: Anna', exact: true }), removePeter = editor(page).getByRole('button', { name: 'Remove face tag: Peter', exact: true });
    const label = remove => remove.locator('xpath=..');
    await expect(label(removeAnna)).toHaveCSS('opacity', '0');
    await expect(label(removePeter)).toHaveCSS('opacity', '0');
    await anna.tap();
    await expect(label(removeAnna)).toHaveCSS('opacity', '1');
    await peter.tap();
    await expect(label(removeAnna)).toHaveCSS('opacity', '0');
    await expect(label(removePeter)).toHaveCSS('opacity', '1');
    // At the corner of the photo the name still fits.
    const name = await box(label(removePeter)), area = await box(stage(page));
    expect(name.right).toBeLessThanOrEqual(area.right);
    expect(name.bottom).toBeLessThanOrEqual(area.bottom);
    await shot(page, 'phone-tag-name');

    await editor(page).getByRole('button', { name: 'Tag People', exact: true }).tap();
    await expect(editor(page).getByRole('button', { name: /^Detected face \d$/ })).toHaveCount(2);
    await expect(label(removePeter)).toHaveCSS('opacity', '0');
    // Right below Anna's dot, where her hidden name used to catch the tap.
    const dot = await box(anna);
    await page.touchscreen.tap(dot.x + dot.width / 2, dot.bottom + 8);
    await expect(page.getByTestId('name-face')).toBeVisible();
    await page.getByTestId('name-face').getByRole('button', { name: 'Cancel', exact: false }).first().tap();
    await editor(page).getByRole('button', { name: 'Done', exact: true }).tap();
    await anna.tap();
    await removeAnna.tap();
    await expect(anna).toHaveCount(0);
  });

  test('a swipe changes the photo in editing, viewing and a playing slideshow, and there are no side arrows', async ({ page }) => {
    await seed(page);
    await open(page, 2);
    await expect(page.getByRole('button', { name: 'Next photo', exact: true })).toHaveCSS('opacity', '0');
    await expect(page.getByRole('button', { name: 'Previous photo', exact: true })).toHaveCSS('opacity', '0');
    await drag(page, await middle(stage(page)), [30, 0]); // too short
    await expect(position(page)).toHaveText('2 / 3');
    await drag(page, await middle(stage(page)), [-180, 10]);
    await expect(position(page)).toHaveText('3 / 3');
    await drag(page, await middle(stage(page)), [-180, 0]); // nothing after the last one
    await expect(position(page)).toHaveText('3 / 3');
    await drag(page, await middle(stage(page)), [180, 0]);
    await expect(position(page)).toHaveText('2 / 3');
    // Up and down still scrolls the details.
    await drag(page, await middle(stage(page)), [0, -150]);
    await expect(position(page)).toHaveText('2 / 3');
    await expect.poll(async () => (await box(stage(page))).y).toBeLessThan(-50);
    await expect(editor(page).getByRole('button', { name: 'Close', exact: true })).toBeInViewport(); // always at hand
    await editor(page).getByRole('button', { name: 'Close', exact: true }).tap();

    await view(page);
    await open(page, 2);
    await expect(viewer(page)).toBeVisible();
    await shot(page, 'phone-viewer');
    await drag(page, await middle(stage(page)), [-180, 0]);
    await expect(position(page)).toHaveText('3 / 3');
    await viewer(page).getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(viewer(page)).toHaveCount(0);

    await page.evaluate(async () => { const { storageService } = await import('/services/storageService.ts'); storageService.saveSettings({ ...storageService.getSettings(), slideSeconds: 60 }); });
    await page.reload();
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).tap();
    await drag(page, await middle(stage(page)), [-180, 0]);
    await expect(position(page)).toHaveText('2 / 3');
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeAttached(); // goes on playing
    await shot(page, 'phone-slideshow');
  });

  for (const mode of ['editing', 'viewing']) test(`pinching zooms the photo and not the app while ${mode}`, async ({ page }) => {
    await seed(page);
    if (mode === 'viewing') await view(page);
    await open(page, 2);
    await expect.poll(async () => (await box(picture(page))).width).toBeGreaterThan(300);
    const before = await box(picture(page)), center = await middle(stage(page));
    await pinch(page, center, 30, 90);
    await expect.poll(async () => (await box(picture(page))).width / before.width).toBeGreaterThan(2.5);
    expect(await appZoom(page)).toBe(1);
    await shot(page, `phone-zoom-${mode}`);
    // One finger now moves the photo instead of leaving it.
    const zoomed = await box(picture(page));
    await drag(page, center, [-120, 0]);
    await expect(position(page)).toHaveText('2 / 3');
    expect((await box(picture(page))).x).toBeLessThan(zoomed.x - 80);
    await pinch(page, center, 120, 20, true);
    await expect.poll(async () => (await box(picture(page))).width).toBeCloseTo(before.width, 0);
    await pinch(page, center, 30, 60, true);
    await page.getByRole('button', { name: 'Show the whole photo', exact: true }).tap();
    await expect.poll(async () => (await box(picture(page))).width).toBeCloseTo(before.width, 0);
    // Outside the photo a pinch does nothing at all.
    if (mode === 'editing') { await pinch(page, [195, 700], 30, 120); expect(await appZoom(page)).toBe(1); }
  });

  test('a face tapped on a zoomed photo is tagged where it is', async ({ page }) => {
    await seed(page);
    await open(page, 3);
    await editor(page).getByRole('button', { name: 'Tag People', exact: true }).tap();
    await expect(editor(page).getByRole('button', { name: /^Detected face \d$/ })).toHaveCount(2);
    await pinch(page, await middle(stage(page)), 30, 75);
    await expect(page.getByTestId('name-face')).toHaveCount(0); // pinching is not tapping
    const area = await box(picture(page)), [x, y] = await middle(stage(page));
    await page.touchscreen.tap(x + 20, y + 30);
    await page.getByTestId('name-face').getByRole('option', { name: 'Anna', exact: true }).tap();
    const tag = await page.evaluate(async () => (await (await import('/services/storageService.ts')).storageService.loadPhotos()).find(photo => photo.id === 'phone-3').faceTags[0]);
    expect(tag.x).toBeCloseTo((x + 20 - area.x) / area.width * 100, 0);
    expect(tag.y).toBeCloseTo((y + 30 - area.y) / area.height * 100, 0);
  });
});

test.describe('on a phone held sideways', () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  test('naming still gets the whole screen and a usable list', async ({ page }) => {
    await seed(page);
    await open(page, 2);
    await shot(page, 'side-editor');
    await editor(page).getByRole('button', { name: 'Tag People', exact: true }).tap();
    expect((await box(stage(page))).width).toBeGreaterThan(800);
    await editor(page).getByRole('button', { name: 'Detected face 1', exact: true }).tap();
    const list = await box(page.getByTestId('name-face').getByRole('listbox'));
    expect(list.y).toBeGreaterThan(0);
    expect(list.bottom).toBeLessThanOrEqual(390);
    expect(list.height).toBeGreaterThan(80);
    await shot(page, 'side-naming');
  });
});

test.describe('with a mouse', () => {
  test('the wheel, the buttons and a double click zoom the photo, and dragging moves it', async ({ page }) => {
    await seed(page);
    await open(page, 2);
    const width = async () => (await box(picture(page))).width;
    await expect.poll(width).toBeGreaterThan(300);
    const before = await width(), [x, y] = await middle(stage(page));
    await shot(page, 'desktop-editor');
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -300);
    await expect.poll(width).toBeGreaterThan(before * 1.2);
    await page.mouse.wheel(0, -300);
    const zoomed = await box(picture(page));
    await page.mouse.down();
    await page.mouse.move(x - 60, y, { steps: 4 });
    await page.mouse.up();
    expect((await box(picture(page))).x).toBeLessThan(zoomed.x - 30);
    await page.getByRole('button', { name: 'Show the whole photo', exact: true }).click();
    await expect.poll(width).toBeCloseTo(before, 0);
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect.poll(width).toBeCloseTo(before * 1.5, 0);
    await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await expect.poll(width).toBeCloseTo(before, 0);
    await page.mouse.dblclick(x, y);
    await expect.poll(width).toBeCloseTo(before * 2.5, 0);
    await editor(page).getByRole('button', { name: 'Tag People', exact: true }).click();
    await shot(page, 'desktop-tagging');
  });

  test('viewing is the slideshow standing still: it waits, can be started, and leads to editing', async ({ page }) => {
    await seed(page);
    await view(page);
    await open(page, 2);
    await expect(position(page)).toHaveText('2 / 3');
    await page.waitForTimeout(2200); // two turns of a playing slideshow
    await expect(position(page)).toHaveText('2 / 3');
    await expect(viewer(page)).toContainText('Anna');
    await shot(page, 'desktop-viewer');
    await viewer(page).getByRole('button', { name: 'Play', exact: true }).click();
    await expect(position(page)).toHaveText('3 / 3', { timeout: 4000 });
    await expect(viewer(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible({ timeout: 4000 }); // the end of the row
    await page.goBack();
    await expect(viewer(page)).toHaveCount(0);

    // The slideshow leads to editing too, at the photo on screen.
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
    const show = page.getByRole('dialog', { name: 'Slideshow', exact: true });
    await show.getByRole('button', { name: 'Pause', exact: true }).click();
    await show.getByRole('button', { name: 'Next photo', exact: true }).click();
    const at = await position(page).textContent();
    await show.getByRole('button', { name: 'Enhance / Edit', exact: true }).click();
    await expect(editor(page)).toBeVisible();
    await expect(position(page)).toHaveText(at);
  });

  test('time stands still while someone looks closely at a slide', async ({ page }) => {
    await seed(page);
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    const at = await position(page).textContent();
    await page.waitForTimeout(2200);
    await expect(position(page)).toHaveText(at);
    await page.getByRole('button', { name: 'Show the whole photo', exact: true }).click();
    await expect(position(page)).not.toHaveText(at, { timeout: 4000 });
  });
});
