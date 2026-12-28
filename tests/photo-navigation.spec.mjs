import { test, expect } from '@playwright/test';

async function seed(page) {
  await page.goto('/');
  await page.evaluate(async () => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 400;
    const context = canvas.getContext('2d');
    for (let index = 1; index <= 3; index++) {
      context.fillStyle = ['#695c43', '#436950', '#435469'][index - 1];
      context.fillRect(0, 0, canvas.width, canvas.height);
      await storageService.savePhoto({
        id: `navigation-${index}`, fileName: `photo-${index}.png`, originalUrl: canvas.toDataURL(), uploadDate: index,
        description: `Navigation memory ${index}`, location: index === 2 ? 'Other place' : 'Selected place', people: [],
        tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false,
      });
    }
  });
  await page.reload();
  await expect(page.getByRole('img', { name: 'Navigation memory 3', exact: true })).toBeVisible();
}

const editor = page => page.getByRole('dialog', { name: 'Photo Details', exact: true });
const previous = page => page.getByRole('button', { name: 'Previous photo', exact: true });
const next = page => page.getByRole('button', { name: 'Next photo', exact: true });
const mode = page => page.getByRole('switch', { name: 'Edit mode', exact: true });
const position = page => page.getByLabel('Photo position', { exact: true });

async function navigate(page, direction) {
  const { width, height } = page.viewportSize();
  await page.mouse.move(direction === 'next' ? width - 5 : 5, height / 2);
  await (direction === 'next' ? next(page) : previous(page)).click();
}

async function expectHiddenArrows(page) {
  await expect(previous(page)).toHaveCSS('opacity', '0');
  await expect(next(page)).toHaveCSS('opacity', '0');
}

async function expectRevealed(control) {
  await expect.poll(() => control.evaluate(element => Number(getComputedStyle(element).opacity))).toBeGreaterThan(0.5);
}


async function open(page, index) {
  await page.getByRole('img', { name: `Navigation memory ${index}`, exact: true }).click();
}

async function stored(page, index) {
  return page.evaluate(async index => {
    const { storageService } = await import('/services/storageService.ts');
    return (await storageService.loadPhotos()).find(photo => photo.id === `navigation-${index}`);
  }, index);
}

test('central edit mode applies to every photo until switched back to viewing', async ({ page }) => {
  await seed(page);
  await expect(mode(page)).toBeChecked(); // editing is the default
  await open(page, 3);
  await expect(editor(page)).toBeVisible();
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 3');
  await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(mode(page)).toBeChecked();
  await open(page, 2);
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 2');
  await editor(page).getByRole('button', { name: 'View mode', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Enhance / Edit', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(mode(page)).not.toBeChecked();
  await open(page, 1);
  await expect(page.getByRole('button', { name: 'Enhance / Edit', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Enhance / Edit', exact: true }).click();
  await expect(editor(page)).toBeVisible();
  await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(mode(page)).toBeChecked();
  await open(page, 3);
  await expect(editor(page)).toBeVisible();
});

test('viewing supports buttons and arrow keys in gallery order and goes round at the ends', async ({ page }) => {
  await seed(page);
  await mode(page).setChecked(false);
  await open(page, 3);
  await expect(position(page)).toHaveText('1 / 3');
  await navigate(page, 'next');
  await expect(position(page)).toHaveText('2 / 3');
  await expect(page.getByRole('img', { name: 'Navigation memory 2', exact: true }).last()).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(position(page)).toHaveText('3 / 3');
  await expect(page.getByRole('img', { name: 'Navigation memory 1', exact: true }).last()).toBeVisible();
  await navigate(page, 'next');
  await expect(position(page)).toHaveText('1 / 3');
  await navigate(page, 'previous');
  await expect(position(page)).toHaveText('3 / 3');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(position(page)).toHaveText('1 / 3');
  await expect(page.getByRole('button', { name: 'Enhance / Edit', exact: true })).toBeVisible();
});

test('editor navigation keeps saved metadata and clears unsubmitted drafts between photos', async ({ page }) => {
  await seed(page);
  await open(page, 3);
  await editor(page).getByRole('textbox', { name: 'Description', exact: true }).fill('Edited while browsing');
  await editor(page).getByRole('combobox', { name: 'Person name', exact: true }).fill('Unsubmitted person');
  await navigate(page, 'next');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 2');
  await expect(editor(page).getByRole('combobox', { name: 'Person name', exact: true })).toHaveValue('');
  await expect(position(page)).toHaveText('2 / 3');
  await navigate(page, 'previous');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Edited while browsing');
  await expect.poll(async () => (await stored(page, 3)).description).toBe('Edited while browsing');
  expect((await stored(page, 2)).description).toBe('Navigation memory 2');
  expect((await stored(page, 2)).tags).toEqual([]);
  expect((await stored(page, 2)).people).toEqual([]);
  await navigate(page, 'next');
  await navigate(page, 'next');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 1');
  await expect(next(page)).toBeDisabled();
  await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('img', { name: 'Edited while browsing', exact: true })).toBeVisible();
});

test('arrow keys edit fields without navigating and still navigate outside fields', async ({ page }) => {
  await seed(page);
  await open(page, 2);
  const description = editor(page).getByRole('textbox', { name: 'Description', exact: true });
  await description.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(description).toHaveValue('Navigation memory 2');
  await expect(position(page)).toHaveText('2 / 3');
  const location = editor(page).locator('input[type="text"]').first();
  await location.focus();
  await page.keyboard.press('ArrowRight');
  await expect(position(page)).toHaveText('2 / 3');
  const person = editor(page).getByRole('combobox', { name: 'Person name', exact: true });
  await person.fill('Draft');
  await person.press('ArrowLeft');
  await expect(position(page)).toHaveText('2 / 3');
  await next(page).focus();
  await page.keyboard.press('ArrowRight');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 1');
  await previous(page).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 2');
});

test('both modes navigate only the filtered gallery and keep the current position when switching modes', async ({ page }) => {
  await seed(page);
  await mode(page).setChecked(false);
  await page.getByRole('button', { name: 'All places', exact: true }).click();
  await page.getByRole('group', { name: 'All places', exact: true }).getByRole('checkbox', { name: 'Selected place', exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('img', { name: 'Navigation memory 2', exact: true })).toHaveCount(0);
  await open(page, 3);
  await expect(position(page)).toHaveText('1 / 2');
  await navigate(page, 'next');
  await expect(position(page)).toHaveText('2 / 2');
  await expect(page.getByRole('img', { name: 'Navigation memory 1', exact: true }).last()).toBeVisible();
  await page.getByRole('button', { name: 'Enhance / Edit', exact: true }).click();
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 1');
  await expect(position(page)).toHaveText('2 / 2');
  await navigate(page, 'previous');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 3');
  await expect(previous(page)).toBeDisabled();
  await editor(page).getByRole('button', { name: 'View mode', exact: true }).click();
  await expect(position(page)).toHaveText('1 / 2');
});

test('edits do not reorder the open photo sequence or remove the current photo mid-edit', async ({ page }) => {
  await seed(page);
  await page.getByPlaceholder('Search memories, people, places...').fill('Navigation memory');
  await open(page, 3);
  await editor(page).getByRole('combobox', { name: 'Date Taken precision', exact: true }).selectOption('date');
  await editor(page).getByRole('spinbutton', { name: 'Date Taken year', exact: true }).fill('1900');
  await editor(page).getByRole('combobox', { name: 'Date Taken month', exact: true }).selectOption('1');
  await editor(page).getByRole('spinbutton', { name: 'Date Taken day', exact: true }).fill('1');
  await navigate(page, 'next');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 2');
  await navigate(page, 'previous');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 3');
  await editor(page).getByRole('textbox', { name: 'Description', exact: true }).fill('Edited outside search results');
  await expect(position(page)).toHaveText('1 / 3');
  await navigate(page, 'next');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 2');
  await navigate(page, 'previous');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Edited outside search results');
  await editor(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Edited outside search results', exact: true })).toHaveCount(0);
  await open(page, 2);
  await expect(position(page)).toHaveText('1 / 2');
  await navigate(page, 'next');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 1');
});

test('a delayed save failure belongs to the edited photo when navigating away and back', async ({ page }) => {
  await seed(page);
  await open(page, 3);
  await page.evaluate(async () => {
    // Reuse Vite's loaded module, including its HMR query, to patch the app's singleton.
    const moduleUrl = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/services/storageService.ts')?.name;
    const { storageService } = await import(moduleUrl || '/services/storageService.ts');
    const savePhoto = storageService.savePhoto.bind(storageService);
    storageService.savePhoto = photo => photo.id === 'navigation-3'
      ? new Promise((resolve, reject) => { window.rejectNavigationSave = () => reject(new DOMException('Test save failure', 'QuotaExceededError')); })
      : savePhoto(photo);
  });
  await editor(page).getByRole('textbox', { name: 'Description', exact: true }).fill('Unsaved change on photo 3'); await editor(page).getByRole('textbox', { name: 'Description', exact: true }).blur();
  await page.waitForFunction(() => Boolean(window.rejectNavigationSave));
  await navigate(page, 'next');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 2');
  await page.evaluate(() => window.rejectNavigationSave());
  await expect(editor(page).getByRole('alert')).toHaveCount(0);
  await navigate(page, 'previous');
  await expect(editor(page).getByRole('alert')).toContainText('Changes could not be saved');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Unsaved change on photo 3');
});

test('pending deletion disables navigation and keeps central edit mode after completion', async ({ page }) => {
  await seed(page);
  await open(page, 2);
  await page.evaluate(async () => {
    const moduleUrl = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/services/storageService.ts')?.name;
    const { storageService } = await import(moduleUrl || '/services/storageService.ts');
    const deletePhoto = storageService.deletePhoto.bind(storageService);
    storageService.deletePhoto = async id => {
      await new Promise(resolve => { window.releaseNavigationDeletion = resolve; });
      await deletePhoto(id);
    };
  });
  page.once('dialog', dialog => dialog.accept());
  await editor(page).getByRole('button', { name: 'Delete photo', exact: true }).click();
  await page.waitForFunction(() => Boolean(window.releaseNavigationDeletion));
  await expect(previous(page)).toBeDisabled();
  await expect(next(page)).toBeDisabled();
  await expect(editor(page).getByRole('button', { name: 'View mode', exact: true })).toBeDisabled();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(editor(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Navigation memory 2');
  await page.evaluate(() => window.releaseNavigationDeletion());
  await expect(editor(page)).toHaveCount(0);
  await expect(mode(page)).toBeChecked();
  await open(page, 3);
  await expect(editor(page)).toBeVisible();
});

test('editing reveals only the arrow near the matching viewport edge', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page);
  await mode(page).setChecked(true);
  await open(page, 2);
  await page.mouse.move(720, 450);
  await expectHiddenArrows(page);

  await page.mouse.move(5, 180);
  await expectRevealed(previous(page));
  await expect(next(page)).toHaveCSS('opacity', '0');
  const left = await previous(page).boundingBox();
  expect(left.x).toBeLessThan(80);
  expect(left.y + left.height / 2).toBeCloseTo(450, 0);

  await page.mouse.move(1435, 700);
  await expectRevealed(next(page));
  await expect(previous(page)).toHaveCSS('opacity', '0');
  const right = await next(page).boundingBox();
  expect(right.x + right.width).toBeGreaterThan(1360);
  expect(right.y + right.height / 2).toBeCloseTo(450, 0);

  await navigate(page, 'next');
  await expect(position(page)).toHaveText('3 / 3');
  await page.mouse.move(720, 450);
  await expectHiddenArrows(page);
  await page.keyboard.press('ArrowLeft');
  await expect(position(page)).toHaveText('2 / 3');
  await expectHiddenArrows(page);
  await page.keyboard.press('ArrowLeft');
  await expect(position(page)).toHaveText('1 / 3');

  await page.mouse.move(right.x + right.width / 2, right.y + right.height / 2);
  await expectRevealed(next(page));
  await page.mouse.down();
  await page.mouse.up();
  await expect(position(page)).toHaveText('2 / 3');
  // The next editor/viewer is keyed by photo ID; a stationary pointer must still work.
  await expectRevealed(next(page));
  await page.mouse.down();
  await page.mouse.up();
  await expect(position(page)).toHaveText('3 / 3');
});

test('the panel header with Close stays in view while the details scroll', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await seed(page);
  await open(page, 3);
  const close = editor(page).getByRole('button', { name: 'Close', exact: true });
  const before = await close.boundingBox();
  const remove = editor(page).getByRole('button', { name: 'Delete photo', exact: true });
  await remove.scrollIntoViewIfNeeded();
  await expect(remove).toBeInViewport();
  const after = await close.boundingBox();
  expect(Math.abs(after.y - before.y)).toBeLessThan(2);
  // Nothing shows through between the panel's top edge and the header.
  const gap = await editor(page).getByRole('heading', { name: 'Photo Details', exact: true }).evaluate(heading => {
    const header = heading.closest('.sticky');
    return header.getBoundingClientRect().top - header.parentElement.getBoundingClientRect().top;
  });
  expect(Math.abs(gap)).toBeLessThan(1);
  await close.click(); // fails if anything scrolled over it
  await expect(editor(page)).toHaveCount(0);
});

test('arrow keys and Escape work after ticking a checkbox and after typing, once the photo is clicked', async ({ page }) => {
  await seed(page);
  await open(page, 3);
  await editor(page).getByRole('checkbox').first().click();
  await page.keyboard.press('ArrowRight');
  await expect(position(page)).toHaveText('2 / 3');
  await editor(page).getByRole('textbox', { name: 'Description', exact: true }).fill('Typed text');
  await editor(page).getByRole('img', { name: 'Main view', exact: true }).click();
  await page.keyboard.press('ArrowLeft');
  await expect(position(page)).toHaveText('1 / 3');
  await page.keyboard.press('ArrowRight');
  await editor(page).getByRole('textbox', { name: 'Description', exact: true }).fill('Typed and closed');
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(async () => (await stored(page, 2)).description).toBe('Typed and closed');
});
