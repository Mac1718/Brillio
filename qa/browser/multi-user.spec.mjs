import { test, expect } from '@playwright/test'

const accounts = {
  admin: { email: process.env.E2E_ADMIN_EMAIL || 'qa-browser-admin@brillo.test', password: process.env.E2E_ADMIN_PASSWORD || 'BrowserAdminPass1' },
  manager: { email: process.env.E2E_MANAGER_EMAIL || 'qa-browser-manager@brillo.test', password: process.env.E2E_MANAGER_PASSWORD || 'BrowserManagerPass1' },
  user: { email: process.env.E2E_USER_EMAIL || 'qa-browser-user@brillo.test', password: process.env.E2E_USER_PASSWORD || 'BrowserUserPass1' },
  engineer: { email: process.env.E2E_ENGINEER_EMAIL || 'qa-browser-engineer@brillo.test', password: process.env.E2E_ENGINEER_PASSWORD || 'BrowserEngineerPass1' },
}

async function login(page, account) {
  await page.goto('/')
  await page.getByLabel('Work email').fill(account.email)
  await page.locator('#login-password').fill(account.password)
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await expect(page.locator('body')).not.toContainText('Sign in to Brillio')
}

test.describe('isolated company sessions', () => {
  test('separate accounts share Budget and Engineer remains Hardware-only', async ({ browser }) => {
    const admin = await browser.newContext()
    const manager = await browser.newContext()
    const user = await browser.newContext()
    const engineer = await browser.newContext()
    try {
      await login(await admin.newPage(), accounts.admin)
      await login(await manager.newPage(), accounts.manager)
      await login(await user.newPage(), accounts.user)
      await login(await engineer.newPage(), accounts.engineer)

      const managerPage = manager.pages()[0]
      const userPage = user.pages()[0]
      const engineerPage = engineer.pages()[0]
      await managerPage.goto('/assessments')
      await expect(managerPage.getByText(/Budget records|Assessment Records/i).first()).toBeVisible()
      await userPage.goto('/assessments')
      await expect(userPage.getByText(/Budget records|Assessment Records/i).first()).toBeVisible()
      await engineerPage.goto('/budget')
      await expect(engineerPage).toHaveURL(/\/budget$/)
      await expect(engineerPage.locator('body')).not.toContainText('Sign in to Brillio')
      await engineerPage.goto('/sam')
      await expect(engineerPage).toHaveURL(/\/sam$/)
      await expect(engineerPage.locator('body')).not.toContainText('Sign in to Brillio')
    } finally {
      await Promise.all([admin.close(), manager.close(), user.close(), engineer.close()])
    }
  })
})
