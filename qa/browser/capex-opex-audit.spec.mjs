import { test } from '@playwright/test'

test('capture capex and opex audit', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  const errors = []
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
  await page.goto('/')
  await page.getByLabel('Work email').fill(process.env.E2E_ADMIN_EMAIL || 'qa-browser-admin@brillo.test')
  await page.locator('#login-password').fill(process.env.E2E_ADMIN_PASSWORD || 'BrowserAdminPass1')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await page.waitForTimeout(1200)
  for (const route of ['capex', 'opex']) {
    await page.goto(`/${route}`)
    await page.waitForTimeout(1800)
    await page.screenshot({ path: `test-results/${route}-after-1920.png`, fullPage: true })
    for (const width of [1440, 1366]) {
      await page.setViewportSize({ width, height: 900 })
      await page.screenshot({ path: `test-results/${route}-after-${width}.png`, fullPage: true })
    }
    await page.setViewportSize({ width: 1920, height: 1080 })
    console.log(`${route} console errors`, errors)
    console.log(route, await page.locator('body').innerText())
  }
})
