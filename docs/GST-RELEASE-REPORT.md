# GST price breakdown: implementation and testing report

Branch `release/gst-price-breakdown`, based on `df08f91`.

## Release status: authorised for production

The merchant confirmed that all existing service prices include GST at 18% and authorised the release.

For the CA: the GSTIN is an Uttar Pradesh registration while the registered office is in Delhi. No CGST/SGST/IGST split, SAC code or invoice is shown.
## Before and after

| Where | Before | After |
|---|---|---|
| Service cards, search results | Price only | "Inclusive of 18% GST" under the price |
| Service page, ₹999 | ₹999 | Taxable ₹846.61, GST ₹152.39, total ₹999.00 |
| Cart, ₹149 + ₹999 | Subtotal ₹1,148 | Taxable ₹972.88, GST ₹175.12, total ₹1,148.00 |
| Checkout | Lines and total | Lines, the same split, total, existing seller panel |
| Terms (Pricing and Taxes), FAQ (pricing) | No inclusive statement | States that prices include GST at 18% |

## Calculation

GST is rounded per line in integer paise, then the lines are added. Carts hold one of each service, so there are no quantities.

| Price | Taxable value | GST 18% |
|---:|---:|---:|
| ₹149 | ₹126.27 | ₹22.73 |
| ₹349 | ₹295.76 | ₹53.24 |
| ₹499 | ₹422.88 | ₹76.12 |
| ₹650 | ₹550.85 | ₹99.15 |
| ₹799 | ₹677.12 | ₹121.88 |
| ₹849 | ₹719.49 | ₹129.51 |
| ₹899 | ₹761.86 | ₹137.14 |
| ₹999 | ₹846.61 | ₹152.39 |

## Test results

| Check | Result |
|---|---|
| Typecheck, lint, production build | Pass (build warns about a chunk over 500 kB) |
| Unit and mocked payment contract tests | 851 of 851 pass; 1 suite does not load (below) |
| Playwright, 4 viewport widths | 353 pass, 23 skipped |

**Missing SQL fixture (separate issue):** `api/payments/test-service-101.test.ts` cannot open `supabase/migrations/20260901d_airpay_101_payment_test_service.sql`, which is not in this branch.

Playwright needs `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`; any dummy `*.supabase.co` URL works because requests are mocked.

## Payment compatibility

`api/`, `supabase/`, `src/services/` and the catalogue data are identical to `df08f91`. A browser test confirms the payment request carries the service list and no GST, taxable or amount field, and the Pay button still reads ₹1,148.

## Changed files (allowlist)

```
docs/GST-RELEASE-REPORT.md
e2e/gst.spec.ts
src/components/shared/gst-note.tsx
src/components/shared/index.ts
src/features/cart/components/cart-drawer.tsx
src/features/cart/components/cart-totals.tsx
src/features/faq/data/faq.data.ts
src/features/legal/components/legal-page-layout.tsx
src/features/legal/content/terms.ts
src/features/legal/types.ts
src/features/search/components/search-result-row.tsx
src/features/services/components/micro-service-card.tsx
src/features/services/components/service-card.tsx
src/lib/format.ts
src/lib/gst.test.ts
src/lib/gst.ts
src/routes/pages/faq-page.tsx
src/routes/pages/service-detail-page.tsx
```

## Deployment and rollback

Release steps: push, open a pull request, check the Vercel preview, merge, then check the live pages up to the Pay button without paying.

Rollback target (current production): Vercel deployment `dpl_H2v67YKfd8yHeyDGxrU7c9pdH8Vs`, GitHub deployment `8346551747`, commit `df08f91`,
`https://authentic-media-8kzgsamcn-vishnus-projects-c4d53dca.vercel.app`.

To roll back, promote that deployment in Vercel (Instant Rollback), then revert the merge commit on `main`. No database change is involved.

## Catalogue count

The code catalogue has 17 services and all 17 are tested. The live site listed 15 before this release (Fintech Partner and Collection Partner are not listed). The release brief said 16.

## Revision metadata

Terms is now version `1.1-draft` and the FAQ shows "Last updated 7 December 2026". No effective date is set; the other policies are unchanged.
