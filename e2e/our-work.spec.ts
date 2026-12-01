import { expect, test, type Page } from '@playwright/test'

import { installMocks } from './support/mocks'

// Playback checks need H.264 (E2E_CHANNEL=msedge or chrome); see demo-video.spec.ts.
test.use({ channel: process.env.E2E_CHANNEL })

const showcase = (page: Page) => page.getByRole('region', { name: 'Our work showcase' })
const activeName = (page: Page) => showcase(page).getByRole('heading', { level: 3 })
const srcs = (page: Page) =>
  showcase(page)
    .locator('video')
    .evaluateAll((videos) => videos.map((v) => v.getAttribute('src')))
/** Simulates the active video finishing. */
const endActive = (page: Page) =>
  showcase(page)
    .locator('video:not([aria-hidden])')
    .evaluate((v) => v.dispatchEvent(new Event('ended')))

test.beforeEach(async ({ page }) => {
  await installMocks(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 2, name: 'Our Work' })).toBeAttached()
})

test('loads nothing until scrolled into view, then only the active and next video', async ({ page }) => {
  expect(await srcs(page)).toEqual([null, null, null])

  await showcase(page).scrollIntoViewIfNeeded()
  await expect.poll(() => srcs(page)).toEqual(['/videos/branding-content.mp4', '/videos/cyber-security-basics.mp4', null])

  const videos = showcase(page).locator('video')
  for (const v of await videos.all()) {
    expect(await v.evaluate((el: HTMLVideoElement) => el.muted && !el.loop && !el.controls)).toBe(true)
  }
  await expect(videos).toHaveCount(3)
  await expect(page.getByText(/not client case studies/)).toBeVisible()
})

test('auto-advances on end, wraps after the last, and updates title and link', async ({ page }) => {
  await showcase(page).scrollIntoViewIfNeeded()
  const link = showcase(page).getByRole('link', { name: /View Service/ })

  await expect(activeName(page)).toHaveText('Branding & Content')
  await expect(link).toHaveAttribute('href', '/services/branding-content')

  await endActive(page)
  await expect(activeName(page)).toHaveText('Cyber & Security Basics')
  await expect(link).toHaveAttribute('href', '/services/cyber-security-basics')
  await expect(page.getByRole('button', { name: 'Show Cyber & Security Basics demo' })).toHaveAttribute('aria-current', 'true')

  await endActive(page)
  await expect(activeName(page)).toHaveText('Fintech Partner')
  await endActive(page)
  await expect(activeName(page)).toHaveText('Branding & Content')
})

test('previous, next, indicators and View Service navigate', async ({ page }) => {
  await showcase(page).scrollIntoViewIfNeeded()

  await page.getByRole('button', { name: 'Previous demo' }).click()
  await expect(activeName(page)).toHaveText('Fintech Partner')
  await page.getByRole('button', { name: 'Next demo' }).click()
  await expect(activeName(page)).toHaveText('Branding & Content')
  await page.getByRole('button', { name: 'Show Fintech Partner demo' }).click()
  await expect(activeName(page)).toHaveText('Fintech Partner')

  await showcase(page).getByRole('link', { name: 'View Service: Fintech Partner' }).click()
  await expect(page).toHaveURL('/services/fintech-partner')
  await expect(page.getByRole('heading', { level: 1, name: 'Fintech Partner' })).toBeVisible()
})

test('swipes between demos on touch screens', async ({ page }) => {
  await showcase(page).scrollIntoViewIfNeeded()
  const frame = showcase(page).locator('video').first().locator('..')

  const swipe = (fromX: number, toX: number) =>
    frame.evaluate(
      (el, [a, b]) => {
        const touch = (x: number) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 300 })
        el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(a)] }))
        el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [touch(b)] }))
      },
      [fromX, toX],
    )

  await swipe(300, 100)
  await expect(activeName(page)).toHaveText('Cyber & Security Basics')
  await swipe(100, 300)
  await expect(activeName(page)).toHaveText('Branding & Content')
  await swipe(200, 220) // too short: a tap, not a swipe
  await expect(activeName(page)).toHaveText('Branding & Content')
})

test('plays muted only while in view, and play/pause works', async ({ page }) => {
  test.skip(
    !(await page.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.640028"'))),
    'browser has no H.264 decoder',
  )
  const playing = () =>
    showcase(page)
      .locator('video')
      .evaluateAll((vs) => vs.map((v) => !(v as HTMLVideoElement).paused))

  await showcase(page).scrollIntoViewIfNeeded()
  await expect.poll(playing).toEqual([true, false, false])

  await page.getByRole('button', { name: 'Pause showcase' }).click()
  await expect.poll(playing).toEqual([false, false, false])
  await page.getByRole('button', { name: 'Play showcase' }).first().click()
  await expect.poll(playing).toEqual([true, false, false])

  await page.evaluate(() => window.scrollTo(0, 0))
  await expect.poll(playing).toEqual([false, false, false])
})
