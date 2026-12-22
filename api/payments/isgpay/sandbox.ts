import type { ApiRequest, ApiResponse } from '../../_lib/http.js'
import { sendPage } from '../../_lib/isgpay-http.js'
import testerPage from '../../_lib/isgpay-tester-page.js'
import uatPage from '../../_lib/isgpay-uat-page.js'

/**
 * One function for both ISGPay sandbox tools (Vercel function limit).
 * vercel.json rewrites /api/payments/isgpay/{uat,tester} here with ?tool=.
 * Dispatch only: each page enforces its own flags, access key and methods.
 */
export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const tool = req.query?.['tool']
  if (tool === 'uat') return uatPage(req, res)
  if (tool === 'tester') return testerPage(req, res)
  sendPage(res, 404, 'Not found', '<p>Not found.</p>')
}
