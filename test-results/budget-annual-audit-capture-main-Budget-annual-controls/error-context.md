# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: budget-annual-audit.spec.mjs >> capture main Budget annual controls
- Location: qa\browser\budget-annual-audit.spec.mjs:3:1

# Error details

```
Test timeout of 60000ms exceeded.
```

```
Error: locator.click: Test timeout of 60000ms exceeded.
Call log:
  - waiting for getByRole('button', { name: 'Budget', exact: true })

```

# Page snapshot

```yaml
- generic [ref=e3]:
  - banner [ref=e5]:
    - generic [ref=e6]:
      - generic "brillo" [ref=e7]:
        - text: bri
        - generic [ref=e8]: ll
        - text: o
      - generic [ref=e13]: IT Assessment Management
    - generic [aria-hidden] [ref=e14]: Secure accessEncrypted session
  - main [ref=e17]:
    - generic [ref=e18]:
      - region "Welcome Back" [ref=e19]:
        - generic [ref=e20]: Secure Access
        - heading "Welcome Back" [level=1] [ref=e24]
        - paragraph [ref=e25]: Sign in with your work account to open your assessment workspace.
        - generic [ref=e26]:
          - generic [ref=e27]:
            - generic [ref=e28]: Work email
            - textbox "Work email" [ref=e30]:
              - /placeholder: you@company.com
              - text: your-admin@brillo.test
          - generic [ref=e31]:
            - generic [ref=e32]: Password
            - generic [ref=e33]:
              - textbox "Password Show password" [ref=e34]:
                - /placeholder: Enter your password
                - text: StrongPass123!
              - button "Show password" [ref=e35] [cursor=pointer]
          - alert [ref=e39]:
            - generic [ref=e42]: Incorrect email or password
          - button "Login" [ref=e43] [cursor=pointer]
        - paragraph [ref=e46]: Accounts are created by an administrator. Contact your IT team if you need access.
      - paragraph [ref=e47]: Role-based access · Secure sessions · Hashed passwords
  - contentinfo [ref=e51]:
    - generic [ref=e52]: © 2026 brillo
    - generic [ref=e54]: Enterprise IT Assessment Platform
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test'
  2  | 
  3  | test('capture main Budget annual controls', async ({ page }) => {
  4  |   const consoleErrors = []
  5  |   page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  6  |   await page.setViewportSize({ width: 1920, height: 1080 })
  7  |   await page.goto('/')
  8  |   await page.getByLabel('Work email').fill(process.env.E2E_ADMIN_EMAIL || 'qa-browser-admin@brillo.test')
  9  |   await page.locator('#login-password').fill(process.env.E2E_ADMIN_PASSWORD || 'BrowserAdminPass1')
  10 |   await page.getByRole('button', { name: 'Login', exact: true }).click()
> 11 |   await page.getByRole('button', { name: 'Budget', exact: true }).click()
     |                                                                   ^ Error: locator.click: Test timeout of 60000ms exceeded.
  12 |   await page.waitForTimeout(2200)
  13 |   await expect(page.getByText('CAPEX Annual Budget', { exact: true })).toBeVisible()
  14 |   await expect(page.getByText('OPEX Annual Budget', { exact: true })).toBeVisible()
  15 |   for (const width of [1920, 1440, 1366]) {
  16 |     await page.setViewportSize({ width, height: 900 })
  17 |     await page.waitForTimeout(250)
  18 |     await page.screenshot({ path: `test-results/budget-annual-after-${width}.png`, fullPage: true })
  19 |   }
  20 |   console.log('budget console errors', consoleErrors)
  21 |   console.log((await page.locator('main').innerText()).slice(0, 1800))
  22 | })
  23 | 
```