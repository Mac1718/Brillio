import { test, expect } from '@playwright/test'
import { formatCurrency } from '../../src/lib/format.js'

// Regression check for the displayed annual balances. The page must show the
// same annual budget, FY'26 F spend and remaining balance that the persisted
// annual budget API returns, for CAPEX and OPEX separately, before and after a
// browser refresh. Seed the QA server with the 30-row Budget workbook and
// annual budgets for both Cost Types before running this spec.

const EMAIL = process.env.E2E_ADMIN_EMAIL || 'qa-browser-admin@brillo.test'
const PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'BrowserAdminPass1'

async function login(page) {
  await page.goto('/')
  await page.getByLabel('Work email').fill(EMAIL)
  await page.locator('#login-password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Budget', exact: true })).toBeVisible()
}

async function summary(request, fy, costType) {
  const response = await request.get(`/api/budget/summary?financialYear=${encodeURIComponent(fy)}&costType=${costType}`)
  expect(response.ok()).toBeTruthy()
  return response.json()
}

test('CAPEX and OPEX annual balances match the API and survive refresh', async ({ page }) => {
  await login(page)
  const years = await (await page.request.get('/api/budget/years')).json()
  const fy = years.items.includes('FY 2026-27') ? 'FY 2026-27' : years.items.at(-1)
  const capex = await summary(page.request, fy, 'CAPEX')
  const opex = await summary(page.request, fy, 'OPEX')

  await page.goto('/inventory')
  const overview = page.locator('.budget-type-overviews')
  await expect(overview).toContainText(formatCurrency(capex.initialAmount))
  await expect(overview).toContainText(formatCurrency(capex.totalExpenditure))
  await expect(overview).toContainText(formatCurrency(capex.availableBudget))

  await page.reload()
  await expect(overview).toContainText(formatCurrency(capex.initialAmount))
  await expect(overview).toContainText(formatCurrency(capex.totalExpenditure))
  await expect(overview).toContainText(formatCurrency(capex.availableBudget))

  await page.getByRole('tab', { name: /OPEX/ }).click()
  await expect(overview).toContainText(formatCurrency(opex.initialAmount))
  await expect(overview).toContainText(formatCurrency(opex.totalExpenditure))
  await expect(overview).toContainText(formatCurrency(opex.availableBudget))

  for (const [path, data] of [['/capex', capex], ['/opex', opex]]) {
    await page.goto(path)
    const card = page.locator('.cost-management-summary')
    await expect(card).toContainText('Annual budget')
    await expect(card).toContainText(formatCurrency(data.initialAmount, 'INR', true))
    await expect(card).toContainText(formatCurrency(data.totalExpenditure, 'INR', true))
    await expect(card).toContainText(formatCurrency(data.availableBudget, 'INR', true))
    await page.reload()
    await expect(card).toContainText(formatCurrency(data.availableBudget, 'INR', true))
  }
})
