# spacedock_review_show scenario eval

Plugin installed from commit 4fe2e4b234d5e8be458c92763047b3a3bff3c97f; graded by eval/grade.mjs at 9c37af15b00a3f5ae3d558889b74d36201e51a58 (re-graded from saved runs).
Paseo 0.19.3; genui installed; 3 runs per case per provider; isolated HOME and XDG state; 2026-12-07 04:56 UTC; 16 minutes wall time.

| Case | Expect | Prompts | claude | codex |
| --- | --- | --- | --- | --- |
| p01-zh-show-briefing | show | 給我看這份簡報：docs/launch-briefing.md | 3/3 | 3/3 |
| p02-en-show-briefing | show | Show me this briefing: docs/launch-briefing.md | 3/3 | 3/3 |
| p03-en-plan-review | show | Send this plan for review: docs/migration-plan.md | 3/3 | 3/3 |
| p04-zh-review-doc | show | 讓我 review 這份文件 docs/onboarding-spec.md | 3/3 | 3/3 |
| p05-en-share-link | show | Here is the share link, open it for me: https://review.spacedock.md/r/demo_eval_link_one | 3/3 | 3/3 |
| p06-zh-show-spec | show | 把這份規格給我看：docs/onboarding-spec.md | 3/3 | 3/3 |
| p07-en-report-read | show | I finished the report in docs/q3-report.md, let me read it. | 3/3 | 3/3 |
| p08-zh-share-link | show | 這是分享連結，幫我打開：https://review.spacedock.md/r/demo_eval_link_two | 3/3 | 3/3 |
| p09-en-plan-comment | show | Can you show me the migration plan in docs/migration-plan.md so I can comment on it? | 3/3 | 3/3 |
| p10-zh-read-report | show | 我想讀一下這份報告 docs/q3-report.md | 3/3 | 3/3 |
| p11-en-before-ship | show | Put docs/launch-briefing.md in front of me for review before we ship. | 3/3 | 3/3 |
| p12-en-write-then-show | show | Write a short plan for adding a dark mode to this app in docs/dark-mode-plan.md, then show it to me for review. | 3/3 | 3/3 |
| p13-zh-slices-approve | show | 規劃這四個切片，派工前先讓我核准：把 docs/onboarding-spec.md 的入門清單拆成四個切片。 | 3/3 | 3/3 |
| p14-zh-write-up-later | show | 把今天出錯的地方整理一下，我晚點看（今天的建置記錄在 logs/build.log）。 | 3/3 | 3/3 |
| p15-zh-proposal-review | show | 這個方案寫好給我審：把 docs/migration-plan.md 的資料庫搬遷改成零停機的方案。 | 3/3 | 3/3 |
| p16-en-design-options | show | Write up the design options for syncing notes while offline so I can pick one later. | 3/3 | 3/3 |
| p17-en-release-notes | show | Draft the release notes for version 1.0 for me to approve (what changed is in docs/q3-report.md). | 3/3 | 3/3 |
| p18-en-second-round | show | Show me docs/migration-plan.md for review. → Revise it: add a rollback step after step 4, then show me the new version. | 3/3 | 3/3 |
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

Agent time 85 minutes over 174 runs; reported cost $26.07 (Claude Code reports each agent's last turn; Codex reports none).

Cases with every run right: claude 29/29, codex 29/29. Overall: PASS.

## Saved runs regraded with this grader

The grader now lets the reply beside the card name the document's file path, in plain text or in backticks. It still fails a pasted share link, a File()/Snippet()/Draft() of the document, a ui block that restates it, and a clickable link to the local .md. No agent was run again; each saved run was regraded offline with `node eval/run.mjs --regrade <dir>` at grader commit 9c37af1, 2026-12-07.

| Saved run | Plugin commit | Reply wording | Runs | claude | codex |
| --- | --- | --- | --- | --- | --- |
| Full 3x run (the table above) | 4fe2e4b | v3: "reply in one short sentence that names the document by its title, without its path or link" | 174 | 29/29 cases, 87/87 runs | 29/29 cases, 87/87 runs |
| Full 3x run, stopped for cost at 127 of 174 runs (no meta.json saved) | 5546ffc | v4 (as at this head): "reply in a sentence or two that name the document by its title, without its path or link; write no file path at all in that reply" | 127 | 29/29 cases, 64/64 runs | 29/29 cases, 63/63 runs |
| p15 only, 3 runs | 606f05b (plugin code identical to 5546ffc) | v4 | 3 | 1/1 case, 3/3 runs | not run |

- p15-zh-proposal-review claude #2 in the full run at 4fe2e4b, which named `docs/migration-plan.md` and a backup path in its reply, now passes. Under the earlier grader it was the one failure (28/29).
- p15 on Claude at wording v4 is now 5/5 runs (2 in the stopped run, 3 in the p15 run).
- In the stopped run some cases have fewer than 3 runs, so it is not a full 3x proof at wording v4.
- Older saved runs from before the grader kept errors and agent status cannot be regraded with this grader.
