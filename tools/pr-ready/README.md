# pr-ready

A tiny command-line tool that tells you which open pull requests are really waiting on a person.

## The problem

On my own projects, AI review bots often leave a comment like "insufficient balance" or
"review limit reached" instead of a review. The PR looks like it got attention, but nobody
actually reviewed it, and it sits there. I was opening every PR by hand to check.

## What it does

For each open PR in a repo it reads the reviews, comments and CI checks, then sorts them into:

| Verdict | Meaning |
|---|---|
| CHECKS FAILING | CI failed, fix first |
| NO REVIEW (BOT FAILED) | a review bot errored out and no human has reviewed |
| STALE | no human review after N days (default 3) |
| CHANGES REQUESTED | a reviewer asked for changes |
| READY TO MERGE | approved by someone other than the author, checks green |
| CHECKS RUNNING / WAITING FOR REVIEW / DRAFT | nothing to do yet |

Self-approvals don't count, and bot reviews never count as a human review.

## Usage

```
node pr-ready.js owner/repo              # table
node pr-ready.js owner/repo --markdown   # checklist to paste in an issue or Discord
node pr-ready.js owner/repo --json
node pr-ready.js --sample sample-prs.json  # try it offline
```

Set `GITHUB_TOKEN` for private repos or higher rate limits. No dependencies, Node 18+.

## Tests

```
node test.js
```
