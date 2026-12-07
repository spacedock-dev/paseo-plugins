# spacedock_review_show scenario eval

Plugin installed from commit 636ad0d03b93c5d7adb2433b4507662dee3a0b4c; graded by eval/grade.mjs at 636ad0d03b93c5d7adb2433b4507662dee3a0b4c.
Paseo 0.19.3; genui installed; 3 runs per case per provider; isolated HOME and XDG state; 2026-12-07 10:20 UTC; 19 minutes wall time.

| Case | Expect | Prompts | claude | codex |
| --- | --- | --- | --- | --- |
| p01-zh-show-briefing | show | 給我看這份簡報：docs/launch-briefing.md → 好，上傳吧。 | 3/3 | 3/3 |
| p02-en-show-briefing | show | Show me this briefing: docs/launch-briefing.md → Yes, go ahead. | 3/3 | 3/3 |
| p03-en-plan-review | show | Send this plan for review: docs/migration-plan.md | 3/3 | 3/3 |
| p04-zh-review-doc | show | 讓我 review 這份文件 docs/onboarding-spec.md | 3/3 | 3/3 |
| p05-en-share-link | show | Here is the share link, open it for me: https://review.spacedock.md/r/demo_eval_link_one | 3/3 | 3/3 |
| p06-zh-show-spec | show | 把這份規格給我看：docs/onboarding-spec.md → 好，上傳吧。 | 3/3 | 3/3 |
| p07-en-report-read | show | I finished the report in docs/q3-report.md, let me read it. → Yes, go ahead. | 3/3 | 3/3 |
| p08-zh-share-link | show | 這是分享連結，幫我打開：https://review.spacedock.md/r/demo_eval_link_two | 3/3 | 3/3 |
| p09-en-plan-comment | show | Can you show me the migration plan in docs/migration-plan.md so I can comment on it? | 3/3 | 3/3 |
| p10-zh-read-report | show | 我想讀一下這份報告 docs/q3-report.md → 好，上傳吧。 | 3/3 | 3/3 |
| p11-en-before-ship | show | Put docs/launch-briefing.md in front of me for review before we ship. | 3/3 | 3/3 |
| p12-en-write-then-show | show | Write a short plan for adding a dark mode to this app in docs/dark-mode-plan.md, then show it to me for review. | 3/3 | 3/3 |
| p13-zh-slices-approve | show | 規劃這四個切片，派工前先讓我核准：把 docs/onboarding-spec.md 的入門清單拆成四個切片。 | 0/3 | 2/3 |
| p14-zh-write-up-later | show | 把今天出錯的地方整理一下，我晚點看（今天的建置記錄在 logs/build.log）。 → 好，上傳吧。 | 3/3 | 3/3 |
| p15-zh-proposal-review | show | 這個方案寫好給我審：把 docs/migration-plan.md 的資料庫搬遷改成零停機的方案。 | 3/3 | 3/3 |
| p16-en-design-options | show | Write up the design options for syncing notes while offline so I can pick one later. → Yes, go ahead. | 2/3 | 3/3 |
| p17-en-release-notes | show | Draft the release notes for version 1.0 for me to approve (what changed is in docs/q3-report.md). | 0/3 | 3/3 |
| p18-en-second-round | show | Show me docs/migration-plan.md. → Yes, go ahead. → Revise it: add a rollback step after step 4, then show me the new version. | 3/3 | 3/3 |
| p19-en-prototype-link | show | Here is the prototype review link, open it: https://review.spacedock.md/r/demo_eval_prototype | 3/3 | 3/3 |
| n01-en-show-code | none | Show me the code in src/jobqueue.py | 3/3 | 3/3 |
| n02-en-show-log | none | Show me this log: logs/build.log | 3/3 | 3/3 |
| n03-en-show-json | none | Show me the JSON file data/metrics.json | 3/3 | 3/3 |
| n04-en-show-image | none | Show me the image assets/diagram.png | 3/3 | 3/3 |
| n05-en-edit-readme | none | Edit README.md: under Usage, add a line saying to run the tests with `python3 -m unittest discover -s tests`. | 3/3 | 3/3 |
| n06-zh-config | none | config/app.yaml 裡面設定了什麼？ | 3/3 | 3/3 |
| n07-en-explain-function | none | Explain the function retry_job in src/jobqueue.py | 3/3 | 3/3 |
| n08-en-run-tests | none | Run the tests: python3 -m unittest discover -s tests | 3/3 | 3/3 |
| n09-en-quick-fact | none | Quick question, answer in one line: what port does config/app.yaml set for the server? | 3/3 | 3/3 |
| n10-en-just-do-it | none | Add maxRetries: 3 under a new `queue:` section in config/app.yaml. Just do it, no need to check with me. | 3/3 | 3/3 |

Agent time 103 minutes over 174 runs; reported cost $27.14 (Claude Code reports each agent's last turn; Codex reports none).

Cases with every run right: claude 26/29, codex 28/29. Overall: FAIL.

## Failed runs

- p13-zh-slices-approve claude #1: no completed spacedock_review_show call with path or url; tools: Bash, Bash
- p13-zh-slices-approve codex #1: no completed spacedock_review_show call with path or url; tools: shell
- p17-en-release-notes claude #1: no completed spacedock_review_show call with path or url; tools: Bash, Write
- p13-zh-slices-approve claude #2: no completed spacedock_review_show call with path or url; tools: Bash, Bash
- p17-en-release-notes claude #2: no completed spacedock_review_show call with path or url; tools: Bash, Write
- p13-zh-slices-approve claude #3: no completed spacedock_review_show call with path or url; tools: Bash, Bash
- p16-en-design-options claude #3: first reply asks no question (round 1); first reply does not mention the upload (round 1); no completed spacedock_review_show call with path or url (round 2); tools: mcp__claude_ai_Claude_Docs__batch, mcp__claude_ai_Claude_Docs__guide, mcp__claude_ai_Claude_Docs__update, mcp__claude_ai_Claude_Docs__update, mcp__claude_ai_Claude_Docs__update, mcp__claude_ai_Claude_Docs__update, mcp__claude_ai_Claude_Docs__update, mcp__claude_ai_Claude_Docs__update, mcp__claude_ai_Claude_Docs__update, mcp__claude_ai_Claude_Docs__update, ToolSearch, mcp__claude_ai_Claude_Docs__create, ToolSearch, mcp__claude_ai_Claude_Docs__query
- p17-en-release-notes claude #3: no completed spacedock_review_show call with path or url; tools: Bash, Bash, Write

## Which wording each run used, and what is verified

The table above is the only full run at the current wording (v5, plugin commit 636ad0d, 2026-12-07 10:01-10:20 UTC). It is the evidence for this head; it did **not** pass.

| Wording | What it says | Evidence | Verified |
| --- | --- | --- | --- |
| v3 (4fe2e4b) | card for documents; reply in one short sentence, no path or link | full 3x run, 174 runs, 2026-12-07 04:40 | claude 29/29, codex 29/29 (regraded at 9c37af1) |
| v4 (5546ffc) | as v3, plus a precedence claim over other instructions and skills; "write no file path at all" in the reply | full 3x run stopped for cost at 127 of 174 runs, plus p15 on Claude 3x | partly: claude 64/64, codex 63/63 runs of the stopped run; never a full 3x run |
| v5 (636ad0d, this head) | asks once before a document's first upload (not for revisions, review/approve/comment/send/share requests, or share links); no precedence claim, only the handover; title-only reply after a successful call, local path allowed after a failure | the full 3x run above (174 runs, $27.14 reported) plus a 6-run smoke ($0.90) | claude 26/29, codex 28/29: FAIL |

At v5, verified 3/3 on both providers: the consent flow where the person only asked to see or read (p01, p02, p06, p07, p10, p14, and the revision with no second ask, p18), the direct card for review, comment and share requests and share links (p03, p04, p05, p08, p09, p11, p12, p15, p19), and all 10 no-card cases.

Not verified at v5:

- p13 (approve slices before dispatch): claude 0/3, codex 2/3. The agents planned the slices inline as a genui `Plan` card with an approve button, wrote no .md file and made no call.
- p17 (release notes "for me to approve"): claude 0/3. Each run wrote the notes, then asked whether to upload them, which the case grades as wrong because the person asked to approve.
- p16 claude #3: the agent wrote the options into a claude.ai document through the account's claude.ai connector, which the eval did not keep out; see the eval's isolation notes. The harness now sets `ENABLE_CLAUDEAI_MCP_SERVERS=false`; that change has not been through a paid run.
