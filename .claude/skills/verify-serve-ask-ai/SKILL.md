---
name: verify-serve-ask-ai
description: Model-check "Ask AI for a fix" in crashlens serve (POST /api/ai, its button in src/web/page.ts, and POST /api/clear) with TLA+. Use when a change touches the /api/ai route, the `asking` set, how a report is found, stored or cleared in src/server.ts, or the Ask AI button and busy state in src/web/page.ts.
---

# Verify "Ask AI for a fix" (crashlens serve --ai)

`verification/serve-ai/AskAi.tla` models one report, two tabs, each pressing up
to twice while a request is out (Enter works while the page is busy). Its
comments map each step to the code. Two promises:

- **OneSuggestion**: a report gets at most one AI suggestion. Broken, the
  report shows two different AI fixes.
- **OneApiCall**: a report is sent to the API at most once. Broken, the user
  pays twice.

No rule depends on the `analyzed.includes(entry)` check; only its test holds
it. The model does not cover two reports, retries after an API failure, or
anything outside these routes. A pass covers this model at these bounds.

## When the covered code changes

`test/invariants.test.ts` fails when the modeled code changes. Then:

1. Change the matching action in `AskAi.tla` so the model says what the code
   now does. Keep each atomic step equal to the code between two `await`s.
2. Run `verification/serve-ai/check.sh`, and read the result with the pstack
   `/statechart` skill (view: `verification/serve-ai/view.ts`).
3. On a broken rule, replay the steps on the real server as a test. If they
   happen, fix the code. If they can't, fix the model. Never weaken
   `OneSuggestion` or `OneApiCall` to get a pass.
4. When the model matches and the check passes, write the new hash to
   `verification/serve-ai/covered.sha256`.

Each guard in the route has a test that fails when that guard alone is
removed; when you add or change a guard, break it alone and check a test
fails. To allow a second suggestion on purpose, change `OneSuggestion`
deliberately and say why here.
