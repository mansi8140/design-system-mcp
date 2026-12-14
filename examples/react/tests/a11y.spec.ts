import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  // Wait for React to render, so axe never scans an empty page.
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('the screen has no automated accessibility violations', async ({ page }) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);
});

test('pressing Tab reaches the primary button', async ({ page }) => {
  const primary = page.getByRole('button', { name: 'Primary action' });
  await expect(primary).not.toBeFocused();
  await page.keyboard.press('Tab');
  await expect(primary).toBeFocused();
});
