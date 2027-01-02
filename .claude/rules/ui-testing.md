---
name: ui-testing
description: Use when making ANY change to dashboard/ files (components, pages, API routes, styles, config, or lib files)
---

# UI Testing Rule

Any change under `dashboard/` must be verified before declaring done. No exceptions ("small change", "CSS tweak", "lib types only" — still test).

## Iteration loop (token-efficient)
1. Do not start a dev server for the tests. Playwright builds and serves the app itself on `PLAYWRIGHT_PORT` (default 3010).
   It reuses whatever already answers there, so give each worktree its own port or you test another thread's code.
2. While iterating, run ONLY the spec(s) covering what you changed:
   `npx playwright test <spec> --reporter=dot`
3. On failure read only the failing test's error block; fix root cause; re-run that spec.
4. Do NOT take screenshots into context. Assert on DOM text/selectors. Screenshot to disk only on final unexplained failure.
5. Do NOT dump full console logs; grep them for `error|fail`.

## Final gate (before declaring done / committing)
- Run every spec that covers a page, component, route or lib file you changed, plus `tests/smoke.spec.ts`: 0 failures, 0 console errors on `/`, `/dashboard`, `/dashboard/map`.
- The full suite runs in CI on every pull request ("Dashboard browser tests"). Do not merge until it passes. That job is not in "Required CI summary", so check it by name.
- Run the full suite locally only when CI cannot: `npx playwright test --reporter=line`. Never as parallel shards, because each shard runs its own `next build`.
- One heavy job (build, full suite, `tsc`) at a time on this machine. If `uptime` shows a load above the core count, wait for the other thread instead of adding to it. Overload makes good specs fail.
- New behavior requires a new/updated test in `dashboard/tests/`.
- Stop only servers you started, by PID. `pkill -f "next dev"` also kills other threads' servers.

Never commit dashboard changes with failing tests. Use `playwright-pro` skill for authoring/debugging tests.
