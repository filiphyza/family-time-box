import { test, expect } from '@playwright/test';
import { addressOf, archive, openCloudApp } from './cloud-app.mjs';

const OWNER = { role: 'owner', personId: 'me', addedAt: 1, lastSeenAt: Date.now() };
const people = extra => archive({ members: { [addressOf('anna')]: { ...OWNER }, [addressOf('eva')]: { role: 'relative', personId: 'cousin', addedAt: 2 }, ...extra } });
const openPeople = async page => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Configuration', exact: true }).getByRole('button', { name: 'People', exact: true }).click();
  await expect(row(page, 'anna')).toBeVisible();
};
const row = (page, user) => page.getByRole('list', { name: 'Who has access' }).getByRole('listitem').filter({ hasText: addressOf(user) });
const invite = page => page.getByRole('region', { name: 'Invite someone' });
const pick = async (scope, name) => { await scope.getByRole('combobox', { name: 'Who is it in the family tree?' }).fill(name); await scope.getByRole('option', { name: new RegExp(name) }).click(); };

for (const role of ['relative', 'editor']) test(`${role}s do not see who has access`, async ({ page }) => {
  await openCloudApp(page, { role });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Configuration', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'People', exact: true })).toHaveCount(0);
});

test('the owner sees everyone, and cannot change themselves', async ({ page }) => {
  await openCloudApp(page, { data: people() });
  await openPeople(page);
  await expect(row(page, 'anna')).toContainText('Me Novák');
  await expect(row(page, 'anna')).toContainText('Owner');
  await expect(row(page, 'anna').getByRole('button')).toHaveCount(0);
  await expect(row(page, 'anna').getByRole('combobox')).toHaveCount(0);
  await expect(row(page, 'eva')).toContainText('Cousin Novák');
  await expect(row(page, 'eva')).toContainText('Invited, has not signed in yet');
  await expect(row(page, 'eva').getByRole('combobox', { name: /^Role/ })).toHaveValue('relative');
});

test('someone in the tree is invited, with a message to send them', async ({ page }) => {
  const { records } = await openCloudApp(page, { data: people() });
  await openPeople(page);
  const send = invite(page).getByRole('button', { name: 'Invite', exact: true });
  await invite(page).getByRole('textbox', { name: 'Email address', exact: true }).fill(` ${addressOf('Mum')} `);
  await expect(send).toBeDisabled();
  await invite(page).getByRole('combobox', { name: 'Who is it in the family tree?' }).fill('Nobody Known');
  await page.keyboard.press('Enter');
  await expect(invite(page).getByRole('option')).toHaveCount(0);
  await expect(send).toBeDisabled();
  await pick(invite(page), 'Mother');
  await send.click();
  await expect.poll(() => records.members[addressOf('mum')]).toEqual({ role: 'relative', personId: 'mother', addedAt: expect.any(Number), changedBy: addressOf('anna'), changedVia: 'app' });
  await expect(row(page, 'mum')).toContainText('Mother Nováková');
  const message = page.getByRole('textbox', { name: 'Message to send' });
  await expect(message).toHaveValue(`You can now see our Family Time Box: ${new URL('/', page.url()).href}\nSign in with ${addressOf('mum')}: with Google, or choose “Email me a link”.`);
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toBeVisible();
});

test('an address that is wrong or listed already is refused', async ({ page }) => {
  const { records } = await openCloudApp(page, { data: people() });
  await openPeople(page);
  const email = invite(page).getByRole('textbox', { name: 'Email address', exact: true });
  await pick(invite(page), 'Mother');
  await email.fill('mum');
  await invite(page).getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(invite(page).getByRole('alert')).toHaveText('This is not an email address.');
  await email.fill(addressOf('EVA'));
  await invite(page).getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(invite(page).getByRole('alert')).toHaveText('This address already has access.');
  expect(Object.keys(records.members)).toHaveLength(2);
});

test('someone may have two addresses, and the owner is told', async ({ page }) => {
  await openCloudApp(page, { data: people() });
  await openPeople(page);
  await pick(invite(page), 'Cousin');
  await expect(invite(page)).toContainText(`Already has access as ${addressOf('eva')}.`);
  await invite(page).getByRole('textbox', { name: 'Email address', exact: true }).fill(addressOf('eva2'));
  await expect(invite(page).getByRole('button', { name: 'Invite', exact: true })).toBeEnabled();
});

test('role, person and access can be changed', async ({ page }) => {
  const { records, server } = await openCloudApp(page, { data: people() });
  await openPeople(page);
  const eva = records.members;
  await row(page, 'eva').getByRole('combobox', { name: /^Role/ }).selectOption('editor');
  await expect.poll(() => eva[addressOf('eva')]).toMatchObject({ role: 'editor', personId: 'cousin', addedAt: 2, changedBy: addressOf('anna') });
  await row(page, 'eva').getByRole('button', { name: /^Change who this is/ }).click();
  await pick(row(page, 'eva'), 'Uncle');
  await expect.poll(() => eva[addressOf('eva')]).toMatchObject({ role: 'editor', personId: 'uncle' });
  await expect(row(page, 'eva')).toContainText('Uncle Novák');
  page.once('dialog', dialog => dialog.dismiss());
  await row(page, 'eva').getByRole('button', { name: /^Remove access/ }).click();
  expect(eva[addressOf('eva')]).toBeDefined();
  page.once('dialog', dialog => dialog.accept());
  await row(page, 'eva').getByRole('button', { name: /^Remove access/ }).click();
  await expect(row(page, 'eva')).toHaveCount(0);
  expect(eva[addressOf('eva')]).toBeUndefined();
  const last = server.written.filter(({ path }) => path.startsWith('members/')).slice(-2);
  expect(last).toEqual([{ path: `members/${addressOf('eva')}`, fields: { deletingBy: addressOf('anna'), changedBy: addressOf('anna'), changedVia: 'app' } }, { path: `members/${addressOf('eva')}`, deleted: true }]);
});

test('someone whose person is gone from the tree has to be chosen again', async ({ page }) => {
  await openCloudApp(page, { data: people({ [addressOf('jan')]: { role: 'relative', personId: 'gone', addedAt: 3, lastSeenAt: Date.UTC(2026, 4, 6, 12) } }) });
  await openPeople(page);
  await expect(row(page, 'jan')).toContainText('Choose who this is');
  await expect(row(page, 'jan')).toContainText('2026');
});

test('a refused change says so and shows what is stored', async ({ page }) => {
  const { records, server } = await openCloudApp(page, { data: people() });
  await openPeople(page);
  server.denied = true;
  await row(page, 'eva').getByRole('combobox', { name: /^Role/ }).selectOption('editor');
  await expect(row(page, 'eva').getByRole('alert')).toBeVisible();
  await expect(row(page, 'eva').getByRole('combobox', { name: /^Role/ })).toHaveValue('relative');
  expect(records.members[addressOf('eva')].role).toBe('relative');
});

test('a list that cannot be read can be tried again', async ({ page }) => {
  const { server } = await openCloudApp(page, { data: people() });
  server.deniedLists = ['members'];
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Configuration', exact: true }).getByRole('button', { name: 'People', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('The list could not be loaded.');
  server.deniedLists = [];
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(row(page, 'eva')).toBeVisible();
});

for (const width of [1280, 375]) test(`fits ${width} px in Slovak`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await openCloudApp(page, { data: people(), language: 'sk' });
  await page.getByRole('button', { name: 'Nastavenia', exact: true }).click();
  const dialog = page.getByRole('dialog').first();
  await dialog.getByRole('button', { name: 'Ľudia', exact: true }).click();
  await expect(dialog.getByText(addressOf('eva'))).toBeVisible();
  expect(await dialog.evaluate(element => Math.max(...[element, ...element.querySelectorAll('*')].map(item => item.getBoundingClientRect().right)) - window.innerWidth)).toBeLessThanOrEqual(0);
});
