import { expect, test } from '@playwright/test'

const canonicalApkg = process.env.JLT_CANONICAL_APKG

test('renders, reveals, and advances a sandboxed card without a blank frame', async ({ page }) => {
  await page.goto('')
  await expect(page.getByRole('heading', { name: 'Study' })).toBeVisible()
  await page.getByRole('button', { name: 'Try reviewer in test mode' }).click()

  const frame = page.locator('iframe[title]')
  await expect(frame).toBeVisible()
  const card = frame.contentFrame().locator('#jfreq-card')
  await expect(card).toBeVisible()
  await expect.poll(async () => (await card.boundingBox())?.height ?? 0).toBeGreaterThan(200)
  await expect(card).not.toHaveText('')
  await expect(frame.contentFrame().locator('#jfreq-target-root')).not.toHaveText('')

  await page.getByRole('button', { name: 'Show answer' }).click()
  await expect(page.locator('.grade-button')).toHaveCount(4)
  await expect(frame.contentFrame().locator('#jfreq-card')).toBeVisible()
  await page.getByRole('button', { name: /Good/ }).click()
  await expect(page.getByText(/^2 · \d+ due$/)).toBeVisible()
  await expect(frame.contentFrame().locator('#jfreq-card')).toBeVisible()
})

test('reloads the production PWA while fully offline', async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-ipad', 'Playwright WebKit cannot navigate while network emulation is offline; physical iPad verification covers Safari.')
  await page.goto('')
  await expect(page.getByRole('heading', { name: 'Study' })).toBeVisible()
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await page.reload()
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  await context.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.getByRole('heading', { name: 'Study' })).toBeVisible()
  await expect(page.getByText(/Local development mode/)).toBeVisible()
})

test('imports and reviews the external canonical APKG on iPad WebKit', async ({ page }, testInfo) => {
  test.skip(!canonicalApkg, 'Set JLT_CANONICAL_APKG to run the private real-package acceptance test.')
  test.skip(testInfo.project.name !== 'webkit-ipad', 'The private package is exercised once in the primary iPad WebKit project.')
  test.setTimeout(180_000)

  await page.goto('')
  await page.getByRole('button', { name: 'Import Anki package' }).click()
  const decodeStartedAt = Date.now()
  await page.locator('input[type="file"]').setInputFiles(canonicalApkg!)
  await expect(page.getByRole('status')).toHaveText('Package validated. Review the report before replacement.', { timeout: 120_000 })
  const validationMs = Date.now() - decodeStartedAt

  const report = page.locator('.import-report')
  await expect(report).toContainText('modern-21b')
  await expect(report).toContainText('500')
  await expect(report).toContainText('918')
  await expect(report).toContainText('3603')
  await expect(report).toContainText('513')
  await expect(report).toContainText('Passed')

  const commitStartedAt = Date.now()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Replace current collection from APKG' }).click()
  await downloadPromise
  await expect(page.getByRole('status')).toHaveText('Collection replaced atomically. Validated live mode is active.', { timeout: 60_000 })
  const commitMs = Date.now() - commitStartedAt

  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByText('500 notes · 918 cards')).toBeVisible()
  await expect(page.getByText('Live — validated scheduling history')).toBeVisible()
  await page.getByRole('button', { name: 'Begin' }).click()

  const frame = page.locator('iframe[title]')
  await expect(frame).toBeVisible()
  await expect(frame.contentFrame().locator('#jfreq-card')).toBeVisible()
  await expect(frame.contentFrame().locator('#jfreq-target-root')).not.toHaveText('')
  await page.getByRole('button', { name: 'Show answer' }).click()
  const progress = page.locator('.review-number')
  const progressBefore = await progress.textContent()
  const gradeStartedAt = Date.now()
  await page.getByRole('button', { name: /Good/ }).click()
  await expect.poll(() => progress.textContent(), { timeout: 15_000 }).not.toBe(progressBefore)
  const gradeTransitionMs = Date.now() - gradeStartedAt
  await expect(frame.contentFrame().locator('#jfreq-card')).toBeVisible()
  await expect(frame.contentFrame().locator('#jfreq-target-root')).not.toHaveText('')

  console.log(`JLT real APKG UI acceptance: validation=${validationMs}ms commit=${commitMs}ms grade-transition=${gradeTransitionMs}ms`)
})
