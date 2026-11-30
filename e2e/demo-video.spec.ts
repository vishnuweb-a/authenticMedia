import { expect, test, type Page } from '@playwright/test'

import { installMocks } from './support/mocks'

/** Slug → service title, for every entry in SERVICE_DEMO_VIDEOS. */
const DEMOS = [
  ['fintech-partner', 'Fintech Partner'],
  ['cyber-security-basics', 'Cyber & Security Basics'],
  ['branding-content', 'Branding & Content'],
] as const

// Playwright's bundled Chromium ships without H.264; playback checks need a branded
// browser (E2E_CHANNEL=msedge or chrome) and are skipped otherwise.
test.use({ channel: process.env.E2E_CHANNEL })

const canPlayMp4 = (page: Page) =>
  page.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.640028"') !== '')

for (const [slug, title] of DEMOS) {
  test(`${slug}: detail button opens the demo page and back returns`, async ({ page }) => {
    await installMocks(page)
    await page.goto(`/services/${slug}`)

    await page.getByRole('link', { name: 'Watch Demo Video' }).click()
    await expect(page).toHaveURL(`/services/${slug}/demo`)
    await expect(page.getByRole('heading', { level: 1, name: 'Demo Video' })).toBeVisible()
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
    await expect(page.getByText(/illustrative and uses fictional examples/)).toBeVisible()

    const video = page.locator('video')
    await expect(video).toHaveAttribute('src', `/videos/${slug}.mp4`)
    await expect(video).toHaveAttribute('autoplay', '')
    await expect(video).toHaveAttribute('playsinline', '')
    await expect(video).toHaveAttribute('loop', '')
    await expect(video).toHaveAttribute('preload', 'metadata')
    await expect(video).not.toHaveAttribute('controls', /.*/)
    expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(true)

    await page.getByRole('link', { name: 'Back to Service' }).click()
    await expect(page).toHaveURL(`/services/${slug}`)
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  })
}

test('home service cards link to demos only where one exists', async ({ page }) => {
  await installMocks(page)
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Watch demo video: Tech Maintenance' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Watch demo video: Fintech Partner' }).click()
  await expect(page).toHaveURL('/services/fintech-partner/demo')
  await expect(page.getByRole('heading', { level: 1, name: 'Demo Video' })).toBeVisible()
})

test('services without a demo show no button and no demo page', async ({ page }) => {
  await installMocks(page)
  await page.goto('/services/tech-maintenance')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Watch Demo Video' })).toHaveCount(0)

  for (const path of ['/services/tech-maintenance/demo', '/services/no-such-service/demo']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
    await expect(page.locator('video')).toHaveCount(0)
  }
})

test('a missing video file shows a recoverable error', async ({ page }) => {
  await installMocks(page)
  await page.route('**/videos/fintech-partner.mp4', (route) => route.fulfill({ status: 404, body: '' }))
  await page.goto('/services/fintech-partner/demo')
  await expect(page.getByRole('alert')).toContainText('could not be loaded')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
})

test('autoplays muted; play/pause and fullscreen work; leaving stops playback', async ({ page }) => {
  await installMocks(page)
  await page.goto('/services/cyber-security-basics/demo')
  test.skip(!(await canPlayMp4(page)), 'browser has no H.264 decoder')

  const video = page.locator('video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true)
  expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(true)

  await page.getByRole('button', { name: 'Pause demo video' }).click()
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
  await page.getByRole('button', { name: 'Play demo video' }).first().click()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false)

  await page.getByRole('button', { name: 'Full screen' }).click()
  await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true)
  await page.getByRole('button', { name: 'Exit full screen' }).click()
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull()

  await page.getByRole('link', { name: 'Back to Service' }).click()
  await expect(page.locator('video')).toHaveCount(0)
})

test('blocked autoplay offers a manual play button', async ({ page }) => {
  await page.addInitScript(() => {
    // Like a strict autoplay policy: play() is refused until the user presses something.
    // (navigator.userActivation is already "active" under Playwright, so track it here.)
    let pressed = false
    addEventListener('pointerdown', () => (pressed = true), true)
    const real = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      if (!pressed) return Promise.reject(new DOMException('autoplay blocked', 'NotAllowedError'))
      return real.call(this)
    }
    // Native autoplay would bypass play(); drop the attribute and property.
    Object.defineProperty(HTMLMediaElement.prototype, 'autoplay', { set() {}, get: () => false })
    const setAttribute = Element.prototype.setAttribute
    Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
      if (!(this instanceof HTMLMediaElement && name === 'autoplay')) setAttribute.call(this, name, value)
    }
  })
  await installMocks(page)
  await page.goto('/services/branding-content/demo')
  test.skip(!(await canPlayMp4(page)), 'browser has no H.264 decoder')

  const overlay = page.getByRole('button', { name: 'Play demo video' }).first()
  await expect(overlay).toBeVisible()
  await overlay.click()
  await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true)
})
