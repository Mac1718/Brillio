import { test, expect } from '@playwright/test'

test('capture main Budget annual controls', async ({ page }) => {
  const consoleErrors = []
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto('/')
  await page.getByLabel('Work email').fill(process.env.E2E_ADMIN_EMAIL || 'qa-browser-admin@brillo.test')
  await page.locator('#login-password').fill(process.env.E2E_ADMIN_PASSWORD || 'BrowserAdminPass1')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await page.getByRole('button', { name: 'Budget', exact: true }).click()
  await page.waitForTimeout(2200)
  await expect(page.getByText('CAPEX Annual Budget', { exact: true })).toBeVisible()
  await expect(page.getByText('OPEX Annual Budget', { exact: true })).toBeVisible()
  for (const width of [1920, 1440, 1366]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(250)
    await page.screenshot({ path: `test-results/budget-annual-after-${width}.png`, fullPage: true })
  }
  console.log('budget console errors', consoleErrors)
  console.log((await page.locator('main').innerText()).slice(0, 1800))
})
