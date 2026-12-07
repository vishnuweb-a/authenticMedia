import { expect, test, type Page } from '@playwright/test'

import { ALL_SERVICES } from '../src/features/services/data/catalogue.data'
import { formatInrPaise } from '../src/lib/format'
import { gstBreakdown, splitInclusiveGst } from '../src/lib/gst'
import { installMocks } from './support/mocks'

const LABEL = 'Inclusive of 18% GST'
const CHEAP = ALL_SERVICES.find((s) => s.price === 149)!
const DEAR = ALL_SERVICES.find((s) => s.price === 999)!

const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)

async function openCart(page: Page) {
  await page.getByRole('button', { name: /^Cart, \d+ items?$/ }).click()
  return page.getByRole('dialog')
}

test('every published price carries the GST label', async ({ page }, info) => {
  await installMocks(page)
  for (const path of ['/', '/services']) {
    await page.goto(path)
    const priced = page.getByRole('button', { name: /^Add .+ to cart, ₹/ })
    await expect(priced.first()).toBeVisible()
    await expect(page.getByRole('main').getByText(LABEL)).toHaveCount(await priced.count())
    await noOverflow(page)
    await page.screenshot({ path: info.outputPath(`${path === '/' ? 'home' : 'services'}.png`), fullPage: true })
  }
})

test('a service page breaks its own price down', async ({ page }, info) => {
  await installMocks(page)
  await page.goto(`/services/${DEAR.id}`)
  const aside = page.getByRole('complementary', { name: 'Order summary' })
  await expect(aside).toContainText('Taxable value₹846.61')
  await expect(aside).toContainText('GST (18%)₹152.39')
  await expect(aside).toContainText('Total payable₹999.00')
  await expect(aside).toContainText('The displayed price already includes GST.')
  await noOverflow(page)
  await page.screenshot({ path: info.outputPath('detail.png') })
})

test('cart and checkout agree through add and remove, and the payment request is untouched', async ({ page }, info) => {
  const log = await installMocks(page, { seedCart: [CHEAP.id, DEAR.id] })
  await page.goto('/services')
  const drawer = await openCart(page)
  const expectSplit = async (taxable: string, gst: string, total: string) => {
    await expect(drawer.getByRole('definition').filter({ hasText: taxable })).toBeVisible()
    await expect(drawer.getByRole('definition').filter({ hasText: gst })).toBeVisible()
    await expect(drawer.getByText('Total payable', { exact: true }).locator('..')).toContainText(total)
  }

  await expectSplit('₹972.88', '₹175.12', '₹1,148.00')
  await page.screenshot({ path: info.outputPath('cart.png') })

  await drawer.getByRole('button', { name: `Remove ${CHEAP.title} from cart` }).click()
  await expectSplit('₹846.61', '₹152.39', '₹999.00')
  await drawer.getByRole('button', { name: 'Close cart' }).click()
  await page.getByRole('button', { name: `Add ${CHEAP.title} to cart, ₹149` }).click()
  await openCart(page)
  await expectSplit('₹972.88', '₹175.12', '₹1,148.00')

  await drawer.getByRole('button', { name: 'Proceed to Checkout' }).click()
  await expectSplit('₹972.88', '₹175.12', '₹1,148.00')
  await expect(drawer.getByRole('heading', { name: 'Seller information' })).toBeVisible()
  await expect(drawer).toContainText('GSTIN: 09ABACA8829R1ZU')
  await page.screenshot({ path: info.outputPath('checkout.png') })

  await drawer.getByLabel(/email/i).fill('asha@example.com')
  await drawer.getByRole('checkbox').check()
  const pay = drawer.getByRole('button', { name: 'Pay Now, ₹1,148' })
  await pay.click()
  await expect.poll(() => log.createPaymentBodies.length).toBe(1)
  const body = log.createPaymentBodies[0]!
  expect([...(body.serviceSlugs as string[])].sort()).toEqual([CHEAP.id, DEAR.id].sort())
  expect(JSON.stringify(body)).not.toMatch(/gst|tax|amount|972|175\.12/i)
})

test('an empty cart shows no tax figures', async ({ page }) => {
  await installMocks(page)
  await page.goto('/services')
  const drawer = await openCart(page)
  await expect(drawer.getByRole('button', { name: 'Proceed to Checkout' })).toHaveCount(0)
  await expect(drawer).not.toContainText('GST')
})

test('landscape phone: Pay Now stays reachable', async ({ page }, info) => {
  await installMocks(page, { seedCart: [CHEAP.id, DEAR.id] })
  await page.setViewportSize({ width: 844, height: 390 })
  await page.goto('/services')
  const drawer = await openCart(page)
  await drawer.getByRole('button', { name: 'Proceed to Checkout' }).click()
  const pay = drawer.getByRole('button', { name: /^Pay Now,/ })
  await pay.scrollIntoViewIfNeeded()
  await expect(pay).toBeInViewport()
  await noOverflow(page)
  await page.screenshot({ path: info.outputPath('landscape.png') })
})

test('Terms and FAQ say prices include GST', async ({ page }) => {
  await installMocks(page)
  await page.goto('/terms')
  await expect(page.getByRole('main')).toContainText('Version 1.1-draft')
  await expect(page.getByRole('main')).toContainText('Effective date: to be confirmed on publication')
  await noOverflow(page)
  await expect(page.getByRole('main')).toContainText('Published Service prices include GST at 18%')
  await page.goto('/faq')
  await expect(page.getByRole('main')).toContainText('Last updated 7 December 2026')
  await noOverflow(page)
  await page.getByText('How are service prices determined?').click()
  await expect(page.getByRole('main').getByText('Published prices include GST at 18%.', { exact: false })).toBeVisible()
})

test('search results carry the GST label', async ({ page }, info) => {
  await installMocks(page)
  await page.goto('/services')
  await page.getByRole('button', { name: 'Search services' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Search services').fill(DEAR.title)
  const rows = dialog.getByRole('listitem')
  await expect(rows.filter({ hasText: DEAR.title }).first()).toContainText(LABEL)
  await expect(dialog.getByText(LABEL)).toHaveCount(await rows.count())
  await noOverflow(page)
  await page.screenshot({ path: info.outputPath('search.png') })
})

test('all 17 service pages break their price down', async ({ page }) => {
  test.slow()
  await installMocks(page)
  expect(ALL_SERVICES).toHaveLength(17)
  for (const { id, price } of ALL_SERVICES) {
    const { taxable, gst } = splitInclusiveGst(price, 18)
    await page.goto(`/services/${id}`)
    const aside = page.getByRole('complementary', { name: 'Order summary' })
    await expect(aside).toContainText(`Taxable value${formatInrPaise(taxable)}`)
    await expect(aside).toContainText(`GST (18%)${formatInrPaise(gst)}`)
    await expect(aside).toContainText(`Total payable${formatInrPaise(price)}`)
    await noOverflow(page)
  }
})

test('a cart of all 17 catalogue services adds up in cart and checkout', async ({ page }) => {
  await installMocks(page, { seedCart: ALL_SERVICES.map((s) => s.id) })
  await page.goto('/services')
  const drawer = await openCart(page)
  const { taxable, gst } = gstBreakdown(ALL_SERVICES.map((s) => s.price), 18)
  const total = ALL_SERVICES.reduce((sum, s) => sum + s.price, 0)
  const expectTotals = async () => {
    for (const amount of [taxable, gst]) {
      await expect(drawer.getByRole('definition').filter({ hasText: formatInrPaise(amount) })).toBeVisible()
    }
    await expect(drawer.getByText('Total payable', { exact: true }).locator('..')).toContainText(formatInrPaise(total))
  }
  await expectTotals()
  await drawer.getByRole('button', { name: 'Proceed to Checkout' }).click()
  await expectTotals()
  await noOverflow(page)
})