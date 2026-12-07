import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

import { installMocks } from './support/mocks'

/** MOCKED server and gateway: browser behaviour only, never a real payment. */

async function openCart(page: Page) {
  await page.getByRole('button', { name: /^Cart,/ }).click()
  return page.getByRole('dialog')
}

async function openCheckout(page: Page) {
  const drawer = await openCart(page)
  await drawer.getByRole('button', { name: 'Proceed to Checkout' }).click()
  return drawer
}

async function seriousAxe(page: Page, include: string) {
  const r = await new AxeBuilder({ page }).include(include).withTags(['wcag2a', 'wcag2aa']).analyze()
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)
}

const cartCount = (page: Page, n: number) =>
  expect(page.getByRole('button', { name: new RegExp(`^Cart, ${n} items?$`) })).toBeVisible()

test.describe('sign-in requirement', () => {
  const NOTE = 'You need to sign in or create an account to pay.'

  test('is stated on the cart step to a signed-out shopper only', async ({ page }) => {
    await installMocks(page, { signedIn: false, seedCart: ['tech-maintenance'] })
    await page.goto('/services')
    await expect((await openCart(page)).getByText(NOTE)).toBeVisible()
  })

  test('is not shown to a signed-in shopper', async ({ page }) => {
    await installMocks(page, { seedCart: ['tech-maintenance'] })
    await page.goto('/services')
    const drawer = await openCart(page)
    await expect(drawer.getByRole('button', { name: 'Proceed to Checkout' })).toBeVisible()
    await expect(drawer.getByText(NOTE)).toHaveCount(0)
  })
})

test('Pay Now stays reachable on a landscape phone with an error showing', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await installMocks(page, { seedCart: ['tech-maintenance'] })
  await page.goto('/services')
  const drawer = await openCheckout(page)
  const pay = drawer.getByRole('button', { name: /^Pay Now,/ })
  await pay.click()
  await expect(drawer.getByText('Please accept the Terms')).toBeVisible()
  // Centred: scrollIntoViewIfNeeded can stop a fraction of a pixel short.
  await pay.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await expect(pay).toBeInViewport({ ratio: 1 })
})

test.describe('cart loading and errors', () => {
  test('a rejected add is undone, reported and retryable', async ({ page }, info) => {
    const log = await installMocks(page, { cartFailure: 'write' })
    await page.goto('/services')
    await page.getByRole('button', { name: 'Add Tech Maintenance to cart' }).click()
    await cartCount(page, 0)
    const drawer = await openCart(page)
    await expect(drawer.getByRole('alert')).toContainText('We could not add that service.')
    await page.screenshot({ path: `test-results/screenshots/${info.project.name}/cart-error.png` })
    expect(await seriousAxe(page, '[role="dialog"]')).toEqual([])

    log.cartFailure = null
    await drawer.getByRole('button', { name: 'Retry' }).click()
    await expect(drawer.getByText('Tech Maintenance')).toBeVisible()
    await expect(drawer.getByRole('alert')).toHaveCount(0)
  })

  test('a rejected removal keeps the line', async ({ page }) => {
    const log = await installMocks(page, { seedCart: ['tech-maintenance'] })
    await page.goto('/services')
    const drawer = await openCart(page)
    await expect(drawer.getByText('Tech Maintenance')).toBeVisible()
    log.cartFailure = 'write'
    await drawer.getByRole('button', { name: 'Remove Tech Maintenance from cart' }).click()
    await expect(drawer.getByRole('alert')).toContainText('We could not remove that item.')
    await expect(drawer.getByText('Tech Maintenance')).toBeVisible()
  })

  test('an unreadable cart is not shown as empty', async ({ page }) => {
    const log = await installMocks(page, { seedCart: ['tech-maintenance'], cartFailure: 'read' })
    await page.goto('/services')
    const drawer = await openCart(page)
    await expect(drawer.getByRole('alert')).toContainText('We could not load your cart.')
    await expect(drawer.getByText('Your cart is empty')).toHaveCount(0)
    log.cartFailure = null
    await drawer.getByRole('button', { name: 'Retry' }).click()
    await expect(drawer.getByText('Tech Maintenance')).toBeVisible()
  })

  test('shows loading while the saved cart is on its way', async ({ page }) => {
    await installMocks(page, { seedCart: ['tech-maintenance'] })
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route(/rpc\/get_cart/, async (route) => { await held; await route.fallback() })
    await page.goto('/services')
    const drawer = await openCart(page)
    await expect(drawer.getByText('Loading your cart')).toBeVisible()
    release()
    await expect(drawer.getByText('Tech Maintenance')).toBeVisible()
  })
})

test.describe('company and seller information', () => {
  const SIZES = [[390, 844], [844, 390], [768, 1024], [1200, 800], [1440, 900]] as const
  const GSTIN = '09ABACA8829R1ZU'

  test.beforeEach(() => {
    test.skip(test.info().project.name !== 'desktop-1440', 'sets its own viewports')
  })

  for (const [width, height] of SIZES) {
    test(`both addresses, no sideways scroll at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await installMocks(page, { signedIn: false, seedCart: ['tech-maintenance'] })
      const noOverflow = () =>
        page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

      for (const path of ['/', '/about', '/contact', '/terms', '/privacy', '/refund', '/service-delivery-policy', '/grievance-redressal', '/faq']) {
        await page.goto(path)
        const footer = page.locator('footer')
        await expect(footer).toContainText('Manish Global Mall')
        await expect(footer).toContainText('Ithum Heights')
        await expect(footer).toContainText(GSTIN)
        expect(await noOverflow(), path).toBeLessThanOrEqual(0)
        if (path === '/about' || path === '/contact') {
          await page.screenshot({ path: `test-results/screenshots/company/${path.slice(1)}-${width}.png`, fullPage: true })
        }
      }

      await page.goto('/services')
      const drawer = await openCheckout(page)
      const seller = drawer.getByRole('region', { name: 'Seller information' })
      await expect(seller).toContainText(GSTIN)
      await expect(seller).toContainText('Ithum Heights')
      for (const name of ['Terms & Conditions', 'Privacy Policy', 'Refund & Cancellation Policy', 'Service Delivery Policy']) {
        await expect(drawer.getByRole('link', { name })).toBeVisible()
      }
      expect(await drawer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await seller.scrollIntoViewIfNeeded()
      await page.screenshot({ path: `test-results/screenshots/company/checkout-${width}.png` })
      expect(await seriousAxe(page, '[role="dialog"]')).toEqual([])
    })
  }
})
