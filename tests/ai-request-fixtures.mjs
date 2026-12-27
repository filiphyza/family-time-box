// Shared by the tests of paid AI requests.
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
export const caption = text => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ description: text, location: '', people_count: 0 }) }] } }] });
export const restoredImage = data => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data } }] } }] });

/** Opens an archive with one photo and one document. `paid` gets the host of every POST outside; nothing reaches a real host. */
export const open = async (page, context, onPost, onGet = () => undefined, { restoration = 'flux', photos = ['photo'], pages = 1 } = {}) => {
  const paid = [];
  await context.route(url => url.protocol.startsWith('http') && url.hostname !== '127.0.0.1', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (request.method() === 'POST') paid.push(new URL(request.url()).hostname);
    const answer = await (request.method() === 'POST' ? onPost : onGet)(request);
    return answer ? route.fulfill({ headers: CORS, ...answer }) : route.abort();
  });
  await page.goto('/');
  await page.evaluate(async ({ restoration, photos, pages }) => {
    for (const name of ['gemini', 'fal']) localStorage.setItem(`ancestry-lens-${name}-key`, 'test-key');
    localStorage.setItem('ancestry-lens-restoration-provider', restoration);
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language: 'en', storageType: 'local' });
    const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 80;
    canvas.getContext('2d').fillRect(0, 0, 60, 80);
    const image = canvas.toDataURL();
    for (const [index, id] of photos.entries()) await storageService.savePhoto({ id, fileName: `${id}.png`, uploadDate: photos.length - index, description: '', location: '', dateOfPhoto: '', people: [], tags: [], faceTags: [], isRestoring: false, originalUrl: image });
    const scans = [];
    for (let index = 0; index < pages; index++) scans.push(await storageService.storeDocumentPage('letter', image, `letter-${index + 1}.png`));
    await storageService.saveDocument({ id: 'letter', uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: '', pages: scans });
  }, { restoration, photos, pages });
  await page.reload();
  return paid;
};
export const openPhoto = async (page, position = 0) => {
  await page.getByRole('button', { name: 'Photos', exact: true }).first().click();
  await page.locator('main img').nth(position).click();
  return page.getByRole('dialog', { name: 'Photo Details', exact: true });
};
export const openDocument = async page => {
  await page.getByRole('button', { name: 'Documents', exact: true }).first().click();
  await page.locator('.doc-tile').click();
  const editor = page.getByRole('dialog', { name: 'Document details', exact: true });
  const viewer = page.getByRole('dialog', { name: 'Document viewer', exact: true });
  await editor.or(viewer).waitFor();
  if (await viewer.isVisible()) await viewer.getByRole('button', { name: 'Edit', exact: true }).click();
  return editor;
};
