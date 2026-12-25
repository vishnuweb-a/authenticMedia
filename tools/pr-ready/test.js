'use strict';
const assert = require('assert');
const { judge, isBotFailure } = require('./pr-ready');
const now = Date.parse('2026-12-25T00:00:00Z');
const base = { number: 1, title: 't', url: 'u', draft: false, created_at: '2026-12-24T00:00:00Z', author: 'me', reviews: [], comments: [], checks: [] };

assert(isBotFailure('Copilot was unable to review this pull request'));
assert(isBotFailure('Warning Review limit reached'));
assert(!isBotFailure('Looks good to me'));
assert.strictEqual(judge({ ...base, comments: [{ user: 'b[bot]', bot: true, body: 'Insufficient balance' }] }, { days: 3, now }).verdict, 'NO REVIEW (BOT FAILED)');
assert.strictEqual(judge({ ...base, created_at: '2026-12-10T00:00:00Z' }, { days: 3, now }).verdict, 'STALE');
assert.strictEqual(judge({ ...base, reviews: [{ user: 'x', bot: false, state: 'APPROVED' }] }, { days: 3, now }).verdict, 'READY TO MERGE');
assert.strictEqual(judge({ ...base, checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }] }, { days: 3, now }).verdict, 'CHECKS FAILING');
assert.strictEqual(judge({ ...base, draft: true }, { days: 3, now }).verdict, 'DRAFT');
assert.strictEqual(judge({ ...base, reviews: [{ user: 'me', bot: false, state: 'APPROVED' }] }, { days: 3, now }).verdict, 'WAITING FOR REVIEW', 'self-approval does not count');
console.log('All tests passed.');
