import { test, expect } from '@playwright/test';
import { addressOf, archive, openCloudApp } from './cloud-app.mjs';

const address = page => page.getByRole('textbox', { name: 'Email address', exact: true });
const ask = async (page, email = addressOf('mum')) => { await address(page).fill(email); await page.getByRole('button', { name: 'Email me a link', exact: true }).click(); };
const signedIn = page => page.locator('.rk-gallery img').first().waitFor();
const signedOut = { user: null, waitFor: false, role: 'relative', personId: 'mother' };
/** Opens the link that was sent. A mail program opens it as a new page. */
const open = async (page, server, link = server.links.at(-1)) => { await page.goto(server.openLink(link)); };

test('someone without a Google account signs in with a link sent to their address', async ({ page }) => {
  const { server } = await openCloudApp(page, signedOut);
  await ask(page, ` ${addressOf('Mum')} `);
  await expect(page.getByRole('status')).toHaveText(`We sent a link to ${addressOf('mum')}. It may be in spam.`);
  expect(server.links).toEqual([expect.objectContaining({ email: addressOf('mum'), returnTo: new URL('/', page.url()).href })]);
  await open(page, server);
  await signedIn(page);
  expect(new URL(page.url()).search).toBe('');
  expect(await page.evaluate(() => localStorage.getItem('ftb-sign-in-email'))).toBeNull();
  await page.reload();
  await signedIn(page); // the used link is not opened again
});

test('on another device it first asks for the address', async ({ page }) => {
  const { server } = await openCloudApp(page, signedOut);
  await ask(page);
  await expect(page.getByRole('status')).toContainText('We sent a link');
  await page.evaluate(() => localStorage.removeItem('ftb-sign-in-email'));
  await open(page, server);
  await expect(page.getByText('Enter the address this link was sent to.', { exact: true })).toBeVisible();
  await address(page).fill(addressOf('dad'));
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('The link was sent to another address.');
  await address(page).fill(addressOf('mum'));
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await signedIn(page);
  expect(new URL(page.url()).search).toBe('');
});

test('a link that was used or has expired says so, and a new one can be sent', async ({ page }) => {
  test.slow(); // opens the app three times
  const { server } = await openCloudApp(page, signedOut);
  await ask(page);
  await expect(page.getByRole('status')).toContainText('We sent a link');
  server.links[0].used = true;
  await open(page, server);
  await expect(page.getByRole('alert')).toHaveText('This link has expired or was already used. Ask for a new one.');
  expect(new URL(page.url()).search).toBe('');
  await ask(page);
  await expect(page.getByRole('status')).toContainText('We sent a link');
  await open(page, server);
  await signedIn(page);
});

test('without a connection the link can be tried again', async ({ page }) => {
  const { server } = await openCloudApp(page, signedOut);
  await ask(page);
  await expect(page.getByRole('status')).toContainText('We sent a link');
  server.online = false;
  await open(page, server);
  await expect(page.getByRole('alert')).toContainText('did not complete');
  server.online = true;
  await expect(address(page)).toHaveValue(addressOf('mum'));
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await signedIn(page);
});

test('a link that cannot be sent says so and keeps the address', async ({ page }) => {
  const { server } = await openCloudApp(page, signedOut);
  server.online = false;
  await ask(page);
  await expect(page.getByRole('alert')).toHaveText('The link could not be sent. Check the address and try again.');
  await expect(address(page)).toHaveValue(addressOf('mum'));
});

test('someone who was not invited gets a link too, and is told after signing in', async ({ page }) => {
  const { server } = await openCloudApp(page, { ...signedOut, role: null });
  await ask(page, addressOf('stranger'));
  await expect(page.getByRole('status')).toContainText('We sent a link');
  await open(page, server);
  await expect(page.getByRole('heading', { name: 'This account does not have access', exact: true })).toBeVisible();
  await expect(page.getByText(addressOf('stranger'))).toBeVisible();
});

test('someone who is signed in already stays signed in', async ({ page }) => {
  const { server } = await openCloudApp(page, { data: archive() });
  await page.goto(server.openLink({ email: addressOf('mum'), returnTo: new URL('/', page.url()).href, code: 'old' }));
  await signedIn(page);
  await expect(page.getByRole('button', { name: `Sign out (${addressOf('anna')})`, exact: true })).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
});

test('the page fits a phone in Slovak, and still offers Google', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openCloudApp(page, { ...signedOut, language: 'sk' });
  await expect(page.getByRole('button', { name: 'Pošlite mi odkaz', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Prihlásiť sa cez Google', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
