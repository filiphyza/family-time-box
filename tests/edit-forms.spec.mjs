import { test, expect } from '@playwright/test';

const seed = async (page, extra = {}) => {
  await page.goto('/');
  await page.evaluate(async extra => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas');
    canvas.width = 400; canvas.height = 300; canvas.getContext('2d').fillRect(0, 0, 400, 300);
    const { SFACE_MODEL_ID } = await import('/services/faceRecognition.ts');
    const face = { id: 'f', x: 20, y: 20, width: 20, height: 20, confidence: 1, embedding: Array.from({ length: 128 }, (_, i) => i ? 0 : 1) };
    for (const id of ['one', 'two']) await storageService.savePhoto({ id, fileName: `${id}.png`, originalUrl: canvas.toDataURL(), uploadDate: 1, description: id, dateOfPhoto: '', tags: [], isRestoring: false,
      people: id === 'two' ? ['Anna'] : [], faceTags: id === 'two' ? [{ id: 't', name: 'Anna', x: 30, y: 30 }] : [], faceRecognition: { modelId: SFACE_MODEL_ID, faces: [face] }, ...extra });
    await storageService.saveFamilyTree({ rootId: 'anna', people: [{ id: 'anna', name: 'Anna Nová', birthDate: '1940' }], families: [] });
  }, extra);
  await page.reload();
};
const open = async (page, name = 'one') => {
  await page.getByRole('img', { name, exact: true }).click();
  return page.getByRole('dialog', { name: 'Photo Details', exact: true });
};

test('the photo form has clear sections, and deleting is last and apart from everything else', async ({ page }) => {
  await seed(page);
  const editor = await open(page);
  await expect(editor.getByRole('heading', { level: 3 })).toHaveText(['Date and place', 'People', 'Description', 'Image']);
  const top = async locator => (await locator.boundingBox()).y;
  const remove = editor.getByRole('button', { name: 'Delete photo', exact: true });
  const replace = editor.getByRole('button', { name: 'Replace original', exact: true });
  for (const name of ['Add person', 'Describe with AI', 'AI suggestions', 'Restore & Colorize', 'Replace original']) {
    expect(await top(remove), name).toBeGreaterThan(await top(editor.getByRole('button', { name: new RegExp(`^${name}`) }).first()) + 60);
  }
  const styles = await Promise.all([remove, replace].map(button => button.evaluate(node => getComputedStyle(node).color)));
  expect(styles[0]).not.toBe(styles[1]);
  const asked = page.waitForEvent('dialog').then(async dialog => { const text = dialog.message(); await dialog.dismiss(); return text; });
  await remove.click();
  expect(await asked).toContain('one.png');
  await expect(editor).toBeVisible();
});

test('recognition details stay behind the AI button, which counts suggestions and remembers being open', async ({ page }) => {
  await seed(page);
  let editor = await open(page);
  const toggle = editor.getByRole('button', { name: /^AI suggestions/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveText('AI suggestions1');
  await expect(editor.getByRole('region', { name: 'Face recognition', exact: true })).toHaveCount(0);
  await expect(editor.getByRole('region', { name: 'Date and place suggestions', exact: true })).toHaveCount(0);
  await toggle.click();
  await expect(editor.getByRole('button', { name: 'Confirm name: Anna', exact: true })).toBeVisible();
  await expect(editor.getByRole('region', { name: 'Date and place suggestions', exact: true })).toBeVisible();
  await page.reload();
  editor = await open(page);
  await expect(editor.getByRole('region', { name: 'Face recognition', exact: true })).toBeVisible();
});

test('the person form is divided into sections with the AI wording folded away', async ({ page }) => {
  await seed(page);
  await page.getByRole('button', { name: 'Family tree', exact: true }).first().click();
  const drawer = page.locator('#family-tree-details');
  await drawer.getByRole('button', { name: 'Edit details', exact: true }).click();
  const form = drawer.getByRole('form', { name: 'Edit details', exact: true });
  await expect(form.getByRole('heading', { level: 3 })).toHaveText(['Name', 'Life']);
  await expect(form.getByRole('textbox', { name: 'Name in photo descriptions', exact: true })).toBeHidden();
  await expect(form.getByRole('note')).toHaveCount(0);
  await form.getByText('Name for AI descriptions', { exact: true }).click();
  await expect(form.getByRole('textbox', { name: 'Name in photo descriptions', exact: true })).toBeVisible();
  await expect(form.getByRole('note')).toBeVisible();
});
