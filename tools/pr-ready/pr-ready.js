#!/usr/bin/env node
// pr-ready: tells you which open pull requests are really waiting on a human,
// including the ones where an AI review bot quietly failed (billing, limits, skipped).
// No dependencies. Node 18+.
'use strict';

const BOT_FAILURE_PATTERNS = [
  /insufficient (balance|remaining)/i,
  /unable to review/i,
  /review limit reached/i,
  /subscription is cancelled/i,
  /review skipped/i,
  /please add funds|upgrade your plan/i,
];

function parseArgs(argv) {
  const opts = { days: 3, json: false, markdown: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--days') opts.days = Number(argv[++i]);
    else if (a === '--sample') opts.sample = argv[++i];
    else if (a === '--json') opts.json = true;
    else if (a === '--markdown') opts.markdown = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else rest.push(a);
  }
  opts.repo = rest[0];
  return opts;
}

async function gh(path) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'pr-ready' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com${path}`, { headers });
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}`);
  return res.json();
}

// Loads every open PR with what we need to judge it: reviews, comments and checks.
async function loadFromGitHub(repo) {
  const prs = await gh(`/repos/${repo}/pulls?state=open&per_page=100`);
  return Promise.all(prs.map(async (pr) => {
    const [reviews, comments, checks] = await Promise.all([
      gh(`/repos/${repo}/pulls/${pr.number}/reviews?per_page=100`),
      gh(`/repos/${repo}/issues/${pr.number}/comments?per_page=100`),
      gh(`/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`).catch(() => ({ check_runs: [] })),
    ]);
    return {
      number: pr.number,
      title: pr.title,
      url: pr.html_url,
      draft: pr.draft,
      created_at: pr.created_at,
      author: pr.user.login,
      reviews: reviews.map((r) => ({ user: r.user.login, bot: r.user.type === 'Bot', state: r.state, body: r.body || '' })),
      comments: comments.map((c) => ({ user: c.user.login, bot: c.user.type === 'Bot', body: c.body || '' })),
      checks: checks.check_runs.map((c) => ({ name: c.name, status: c.status, conclusion: c.conclusion })),
    };
  }));
}

function isBotFailure(text) {
  return BOT_FAILURE_PATTERNS.some((re) => re.test(text));
}

// Pure function: turns one PR's data into a verdict. Easy to test with sample data.
function judge(pr, { days, now = Date.now() }) {
  const ageDays = Math.floor((now - Date.parse(pr.created_at)) / 86400000);
  const botNotes = [...pr.reviews, ...pr.comments].filter((x) => x.bot);
  const failedBots = [...new Set(botNotes.filter((x) => isBotFailure(x.body)).map((x) => x.user))];
  const humanReviews = pr.reviews.filter((r) => !r.bot && r.user !== pr.author);
  const approved = humanReviews.some((r) => r.state === 'APPROVED');
  const changesRequested = humanReviews.some((r) => r.state === 'CHANGES_REQUESTED');
  const failingChecks = pr.checks.filter((c) => ['failure', 'timed_out', 'cancelled'].includes(c.conclusion)).map((c) => c.name);
  const pendingChecks = pr.checks.filter((c) => c.status !== 'completed').map((c) => c.name);

  let verdict;
  let next;
  if (pr.draft) { verdict = 'DRAFT'; next = 'Mark ready for review when done'; }
  else if (failingChecks.length) { verdict = 'CHECKS FAILING'; next = `Fix ${failingChecks.join(', ')}`; }
  else if (changesRequested) { verdict = 'CHANGES REQUESTED'; next = 'Address the review comments'; }
  else if (approved && !pendingChecks.length) { verdict = 'READY TO MERGE'; next = 'Merge it'; }
  else if (pendingChecks.length) { verdict = 'CHECKS RUNNING'; next = `Wait for ${pendingChecks.join(', ')}`; }
  else if (failedBots.length && !humanReviews.length) { verdict = 'NO REVIEW (BOT FAILED)'; next = `Ask a person to review; ${failedBots.join(', ')} did not run`; }
  else if (!humanReviews.length && ageDays >= days) { verdict = 'STALE'; next = `Ping a reviewer, waiting ${ageDays} days`; }
  else { verdict = 'WAITING FOR REVIEW'; next = 'Give it a little time'; }

  return { number: pr.number, title: pr.title, url: pr.url, ageDays, verdict, next, failedBots, failingChecks };
}

const ORDER = ['CHECKS FAILING', 'NO REVIEW (BOT FAILED)', 'STALE', 'CHANGES REQUESTED', 'READY TO MERGE', 'CHECKS RUNNING', 'WAITING FOR REVIEW', 'DRAFT'];

function printTable(rows) {
  if (!rows.length) { console.log('No open pull requests.'); return; }
  for (const r of rows) {
    console.log(`#${String(r.number).padEnd(5)} ${r.verdict.padEnd(24)} ${String(r.ageDays + 'd').padEnd(5)} ${r.title}`);
    console.log(`       -> ${r.next}`);
  }
  const needYou = rows.filter((r) => ['CHECKS FAILING', 'NO REVIEW (BOT FAILED)', 'STALE', 'CHANGES REQUESTED', 'READY TO MERGE'].includes(r.verdict)).length;
  console.log(`\n${needYou} of ${rows.length} open PRs need a person right now.`);
}

function printMarkdown(rows) {
  console.log('## PRs that need a person\n');
  for (const r of rows) console.log(`- [ ] [#${r.number}](${r.url}) **${r.verdict}**: ${r.next}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || (!opts.repo && !opts.sample)) {
    console.log('Usage: node pr-ready.js owner/repo [--days 3] [--markdown|--json]\n       node pr-ready.js --sample sample-prs.json');
    process.exit(opts.help ? 0 : 1);
  }
  const prs = opts.sample
    ? JSON.parse(require('fs').readFileSync(opts.sample, 'utf8'))
    : await loadFromGitHub(opts.repo);
  const now = opts.sample ? Date.parse('2026-12-25T00:00:00Z') : Date.now();
  const rows = prs.map((p) => judge(p, { days: opts.days, now }))
    .sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict) || b.ageDays - a.ageDays);
  if (opts.json) console.log(JSON.stringify(rows, null, 2));
  else if (opts.markdown) printMarkdown(rows);
  else printTable(rows);
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { judge, isBotFailure };
