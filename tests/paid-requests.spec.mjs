import { test, expect } from '@playwright/test';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
const caption = text => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ description: text, location: '', people_count: 0 }) }] } }] });

/** Opens an archive with one photo and one document. `paid` gets the host of every POST outside; nothing reaches a real host. */
const open = async (page, context, onPost, onGet = () => undefined) => {
  const paid = [];
  await context.route(url => url.protocol.startsWith('http') && url.hostname !== '127.0.0.1', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (request.method() === 'POST') paid.push(new URL(request.url()).hostname);
    const answer = await (request.method() === 'POST' ? onPost : onGet)(request);
    return answer ? route.fulfill({ headers: CORS, ...answer }) : route.abort();
  });
  await page.goto('/');
  await page.evaluate(async () => {
    for (const name of ['gemini', 'fal']) localStorage.setItem(`ancestry-lens-${name}-key`, 'test-key');
    localStorage.setItem('ancestry-lens-restoration-provider', 'flux');
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 80;
    canvas.getContext('2d').fillRect(0, 0, 60, 80);
    const image = canvas.toDataURL();
    await storageService.savePhoto({ id: 'photo', fileName: 'scan.png', uploadDate: 1, description: '', location: '', dateOfPhoto: '', people: [], tags: [], faceTags: [], isRestoring: false, originalUrl: image });
    await storageService.saveDocument({ id: 'letter', uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: '', pages: [await storageService.storeDocumentPage('letter', image, 'letter.png')] });
  });
  await page.reload();
  return paid;
};
const openPhoto = async page => {
  await page.locator('main img').first().click();
  return page.getByRole('dialog', { name: 'Photo Details', exact: true });
};
const openDocument = async page => {
  await page.getByRole('button', { name: 'Documents', exact: true }).first().click();
  await page.locator('.doc-tile').click();
  const editor = page.getByRole('dialog', { name: 'Document details', exact: true });
  if (!await editor.isVisible()) await page.getByRole('dialog', { name: 'Document viewer', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  return editor;
};

for (const [kind, openEditor] of [['photo', openPhoto], ['document', openDocument]]) {
  test(`a double click on Restore or Describe pays once: ${kind}`, async ({ page, context }) => {
    let release;
    const paid = await open(page, context, request => new Promise(resolve => {
      release = () => resolve(request.url().includes('fal') ? { status: 422, json: { detail: 'No' } } : { json: caption('Seen once.') });
    }));
    page.on('dialog', dialog => dialog.accept());
    const editor = await openEditor(page);
    for (const [button, host] of [['Describe with AI', 'generativelanguage.googleapis.com'], [/^Restore( & Colorize| page)?$/, 'queue.fal.run']]) {
      paid.length = 0;
      await editor.getByRole('button', { name: button }).click({ clickCount: 3 });
      await expect.poll(() => paid).toEqual([host]);
      await page.waitForTimeout(500);
      expect(paid).toEqual([host]);
      release();
      await expect(editor.getByRole('button', { name: button })).toBeEnabled();
    }
  });
}

test('a lost connection to fal.ai is not tried again, and the message says that it may have cost money', async ({ page, context }) => {
  const paid = await open(page, context, () => undefined);
  const editor = await openPhoto(page);
  const dialog = page.waitForEvent('dialog');
  await editor.getByRole('button', { name: 'Restore & Colorize', exact: true }).click();
  const message = await dialog;
  expect(message.message()).toContain('may still have been accepted and charged');
  await message.accept();
  await expect(editor.getByRole('button', { name: 'Restore & Colorize', exact: true })).toBeEnabled();
  expect(paid).toEqual(['queue.fal.run']);
});

/** Starts a FLUX restoration that stays in progress until `job.status` is changed. */
const startJob = async (page, context, openEditor, name) => {
  const job = { status: 'IN_PROGRESS', reads: 0, dialogs: [] };
  page.on('dialog', dialog => { job.dialogs.push(dialog.message()); return dialog.accept(); });
  const result = { images: [{ url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }] };
  job.paid = await open(page, context, () => ({ json: { request_id: 'r' } }), request => {
    job.reads++;
    if (job.status === 'REFUSED') return { status: 401, json: {} };
    return { json: request.url().includes('/status') ? { status: job.status, request_id: 'r' } : result };
  });
  job.editor = await openEditor(page);
  await job.editor.getByRole('button', { name, exact: true }).click();
  await expect.poll(() => job.reads).toBeGreaterThan(1);
  return job;
};

test('a restoration that finished while the laptop slept is delivered', async ({ page, context }) => {
  await page.clock.install();
  const job = await startJob(page, context, openPhoto, 'Restore & Colorize');
  await page.clock.fastForward(20 * 60_000); // still running after the first sleep
  const reads = job.reads;
  await expect.poll(() => job.reads).toBeGreaterThan(reads + 1);
  job.status = 'COMPLETED';
  await page.clock.fastForward(8 * 3600_000); // overdue timers fire once, as after opening the lid
  await expect(job.editor.getByRole('button', { name: 'Re-Restore', exact: true })).toBeEnabled({ timeout: 15000 });
  expect(job.dialogs).toEqual([]);
  expect(job.paid).toEqual(['queue.fal.run']);
});

for (const [kind, openEditor, name] of [['photo', openPhoto, 'Restore & Colorize'], ['document', openDocument, 'Restore page']]) {
  test(`the warning is about the model that ran, not the one chosen meanwhile: ${kind}`, async ({ page, context }) => {
    const job = await startJob(page, context, openEditor, name);
    await page.evaluate(() => localStorage.setItem('ancestry-lens-restoration-provider', 'gemini')); // as Settings does
    job.status = 'REFUSED';
    await expect.poll(() => job.dialogs).toEqual([expect.stringContaining('may still have been accepted and charged')]);
  });
}
