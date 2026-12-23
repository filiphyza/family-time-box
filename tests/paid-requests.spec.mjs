import { test, expect } from '@playwright/test';
import { caption, open, openDocument, openPhoto } from './ai-request-fixtures.mjs';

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
