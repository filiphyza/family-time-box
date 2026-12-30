import { serveFirestore } from './firestore-server.mjs';

export const PROJECT = 'demo-roles';
export const addressOf = user => `${user}@example.invalid`;
const TINY = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const NAMED = { me: ['Me', 'Novák'], father: ['Father', 'Novák'], mother: ['Mother', 'Nováková'], uncle: ['Uncle', 'Novák'], cousin: ['Cousin', 'Novák'], grandpa: ['Grandpa', 'Novák'] };
/** Me, my parents, and through my grandfather an uncle with a child: my cousin. */
export const TREE = {
  rootId: 'me', people: Object.entries(NAMED).map(([id, [firstName, lastName]]) => ({ id, name: `${firstName} ${lastName}`, firstName, lastName, ...(id === 'mother' ? { relationshipGender: 'female' } : { relationshipGender: 'male' }) })),
  families: [{ id: 'f1', parentIds: ['father', 'mother'], childIds: ['me'] }, { id: 'f2', parentIds: ['grandpa'], childIds: ['father', 'uncle'] }, { id: 'f3', parentIds: ['uncle'], childIds: ['cousin'] }],
};
export const photo = (id, extra = {}) => ({ id, fileName: `${id}.png`, originalUrl: TINY, thumbnailUrl: TINY, thumbnailSource: 'original', originalRevision: 'legacy-v1', uploadDate: 1, description: '', location: '', notes: '', people: [], tags: [], faceTags: [], dateOfPhoto: '', isRestoring: false, ...extra });
export const letter = (id, extra = {}) => ({ id, name: 'Letter', uploadDate: 1, senders: [], recipients: [], date: '', location: '', description: '', notes: '', pages: ['1', '2'].map(page => ({ id: page, fileName: `${page}.png`, aspect: 1, originalUrl: TINY, thumbnailUrl: TINY })), ...extra });
export const archive = (extra = {}) => ({ [PROJECT]: {
  photos: { one: photo('one', { description: 'Garden', dateOfPhoto: '1950' }) }, documents: { letter: letter('letter') }, archive: { familyTree: structuredClone(TREE) }, ...extra,
} });

/** Lets the page keep the tests' settings, signs `user` in with the real client and opens the app. `role`, `personId`: see serveFirestore. */
export const openCloudApp = async (page, { user = 'anna', data = archive(), language = 'en', settings = {}, waitFor = true, ...options } = {}) => {
  const server = await serveFirestore(page.context(), data, { writes: true, ...options });
  server.deniedLists.push('photoIndexes'); // the page below could keep them on this device before the test begins
  await page.goto('/');
  await page.evaluate(async ({ user, project, language, settings }) => {
    const { storageService } = await import('/services/storageService.ts');
    storageService.saveSettings({ language, storageType: 'cloud', ...settings, firebaseConfig: { apiKey: 'x', authDomain: 'x', projectId: project, storageBucket: 'x', messagingSenderId: 'x', appId: 'x' } });
    const { firebaseAppFor } = await import('/services/firebaseApp.ts');
    const auth = await import((await (await fetch('/services/firebaseApp.ts')).text()).match(/"([^"]*firebase_auth[^"]*)"/)[1]);
    if (user) await auth.signInWithCustomToken(auth.getAuth(firebaseAppFor(storageService.cloudConfig())), user);
  }, { user, project: PROJECT, language, settings });
  await page.goto('about:blank'); // the page above was still loading as its own owner, and may ask the archive for more
  server.deniedLists.length = 0;
  server.sent.length = 0;
  await page.goto('/');
  if (waitFor) await page.locator('.rk-gallery img').first().waitFor();
  return { server, records: data[PROJECT] };
};
