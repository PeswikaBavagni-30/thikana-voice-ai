// End-to-end: the whole demo in a real browser (Edge), against a real server.
// caller app → dispatcher confirms → ambulance assigned → driver accepts/arrives → 112 packet
// → analytics → corridors admin → reset. Run: npm run e2e
import { expect, test } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

const errorsOf = (page) => {
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/tiles|404|favicon/i.test(m.text())) errs.push(m.text()); });
  return errs;
};

test.beforeAll(async ({ request }) => {
  await request.post('/api/demo/reset');
});

test('dispatcher console loads every panel without errors', async ({ page }) => {
  const errs = errorsOf(page);
  await page.goto('/');
  await expect(page.getByText('Incoming calls')).toBeVisible();
  await expect(page.getByRole('link', { name: /112 receiver/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Demo/ })).toBeVisible();
  await expect(page.locator('.leaflet-container').first()).toBeVisible();
  expect(errs).toEqual([]);
});

test('a caller on the caller app reaches the dispatcher', async ({ page }) => {
  const errs = errorsOf(page);
  await page.goto('/call');
  await page.locator('.caller-lang[data-lang="en-IN"]').click();
  await page.locator('#c-call').click();
  await expect(page.locator('#c-talk')).toBeVisible();
  await page.locator('#c-text').fill('Hyderabad side second petrol pump near');
  await page.locator('#c-type button').click();
  for (let i = 0; i < 8; i += 1) {
    if (await page.locator('#c-status').isVisible()) break;
    const option = page.locator('#c-options button').first();
    if (await option.isVisible().catch(() => false)) await option.click();
    else {
      await page.locator('#c-text').fill('yes');
      await page.locator('#c-type button').click();
    }
    await page.waitForTimeout(400);
  }
  await expect(page.locator('#c-status')).toBeVisible();
  await expect(page.locator('#c-status-title')).not.toBeEmpty();
  expect(errs).toEqual([]);
});

test('dispatcher confirms, assigns an ambulance, driver accepts and arrives, 112 receiver gets packets', async ({ page, context }) => {
  await page.goto('/');
  const card = page.locator('.call').filter({ has: page.locator('.live-call-dispatch-confirm') }).first();
  await expect(card).toBeVisible({ timeout: 10_000 });
  await card.locator('.pick-opt input').first().check();
  await card.locator('.live-call-dispatch-confirm').click();
  await expect(page.locator('.call-note.ok').first()).toBeVisible();

  await page.locator('#unit-select').selectOption('AMB-01');
  await page.locator('#assign-btn').click();
  await expect(page.getByText(/Ambulance 01 · waiting for driver/)).toBeVisible();

  const driver = await context.newPage();
  await driver.goto('/driver?unit=AMB-01');
  await driver.locator('#drv-accept').click();
  await expect(driver.locator('#drv-arrive')).toBeVisible();
  await driver.locator('#drv-arrive').click();
  await expect(driver.locator('#drv-arrive')).toHaveCount(0);

  const erss = await context.newPage();
  await erss.goto('/erss');
  await expect(erss.getByText('SIMULATED 112 / 108 RECEIVER')).toBeVisible();
  await expect(erss.locator('.erss-card').first()).toBeVisible();
  expect(await erss.locator('.erss-card').count()).toBeGreaterThanOrEqual(3);
});

test('demo scenario fills the console with three callers', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Demo/ }).click();
  await page.getByRole('button', { name: 'Load 3 demo calls' }).click();
  await expect(page.locator('.call')).toHaveCount(4, { timeout: 10_000 });
  await expect(page.locator('.badge-urgent').first()).toBeVisible();
});

test('analytics shows the calls and the real-audio section', async ({ page }) => {
  const errs = errorsOf(page);
  await page.goto('/analytics');
  await expect(page.locator('.an-tile').first()).toContainText('4');
  await expect(page.getByText('Located by voice')).toBeVisible();
  await expect(page.getByText('Real-audio evaluation')).toBeVisible();
  await expect(page.locator('#an-case option')).not.toHaveCount(1);
  expect(errs).toEqual([]);
});

test('corridor admin lists roads in several cities', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.locator('.adm-item').first()).toBeVisible();
  await expect(page.locator('#adm-count')).toContainText('roads');
});

test('reset empties every screen', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.call').first()).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /Demo/ }).click();
  await page.getByRole('button', { name: 'Reset everything' }).click();
  await expect(page.getByText('Waiting for calls')).toBeVisible({ timeout: 10_000 });
});
