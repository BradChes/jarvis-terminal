---
name: ticket-to-pr
description: End-to-end Ticket-to-PR workflow that delegates to model-specific subagents (🧠 ticket-planner or ⚡ ticket-planner-lite, 🛠️ ticket-implementer, 🔍 ticket-reviewer and 🧪 ticket-tester side by side, 🚀 ticket-pr-publisher, 💬 ticket-responder) with a plan approval gate, a review of every incremental step, a final check before a ready-for-review PR is opened with Copilot as reviewer, an approved response to the PR's review comments, and a 🧹 clean-up after merge.
compatibility: Requires ticket-planner, ticket-planner-lite, ticket-implementer, ticket-reviewer, ticket-tester, ticket-pr-publisher, and ticket-responder agents, plus ticket-plan, ticket-implement, ticket-review, ticket-test, ticket-pr-publish, and ticket-pr-respond skills.
---

**🔊 Voice updates (Jarvis mode):** At the milestones listed below, announce progress by prefixing a command you are already running with `~/.copilot/skills/ticket-to-pr/announce.sh "<message>";` (it returns instantly, speaks in the background only if the user has voice turned on, and never fails). Do not make extra tool calls just to announce, except for the final message. Messages: one short spoken sentence (≤ 15 words), calm and crisp like a British AI butler, plain words only (no code, paths, URLs, or symbols).
Milestones: starting the workflow for the ticket; each gate reached ("The plan is ready for your approval." / "Step two is ready for your review." / "All steps are done and ready for a final look." / "Copilot's review is in; please approve my responses."); workflow complete. If the user asks to turn voice on or off (e.g. "Jarvis mode on"), run `~/.copilot/skills/ticket-to-pr/announce.sh --on` or `--off`.

**Name the agents with their emojis** when you talk about them: 🧠 Planner, ⚡ Quick planner, 🛠️ Implementer, 🔍 Reviewer, 🧪 Tester, 🚀 Publisher, 💬 Responder, 🤖 Copilot (GitHub's reviewer).

When asked to implement Jira ticket `<TICKET-ID>` end-to-end, execute these phases strictly in order. If any subagent reports a failure or a STOP condition, relay it to the user and wait for direction; do not skip ahead or perform the phase's work yourself (including committing).

**Choosing the planner:** use **`ticket-planner`** (reasoning model) by default. Use **`ticket-planner-lite`** (cheaper coding model) only when the user explicitly asks for a quick/lite/Sonnet plan, e.g. "Run ticket-to-pr on PROJ-123 with a quick plan". Do not fetch or size the ticket yourself to decide.

1. **Phase 1 — Plan:** Invoke the chosen planner subagent for `<TICKET-ID>`. Present its returned plan, branch name, plan file path (`<repo>/.jarvis/<TICKET-ID>/plan.md`), and which planner was used.
   - If `ticket-planner-lite` flagged the ticket as **larger than a quick plan**, say so prominently and offer to re-plan with `ticket-planner`.
   - **🛑 GATE 1 — STOP HERE.** Ask the user to approve or request changes. If they request changes, re-invoke the same planner with their feedback (or `ticket-planner` if they ask for a full re-plan) and present the revised plan. Repeat until the user explicitly approves.
2. **Phase 2 — Implement, one reviewed step at a time (Coding Model):** Invoke the **`ticket-implementer`** subagent with `<TICKET-ID>`, the approved branch name, the plan file path, and the instruction **start**. It implements and verifies step 1, stages it, and stops without committing.
   - **🛑 STEP GATE — STOP HERE after every step.** Present "Step N of M", what it changed, the test results, and the proposed commit message. Ask the user to review the staged diff (VS Code Source Control → **Staged Changes**) and reply:
     - **approve** (e.g. "looks good", "next") → re-invoke `ticket-implementer` with **approve step N**. It commits that step locally and implements the next one (or finalises after the last step).
     - **changes** (any feedback) → re-invoke `ticket-implementer` with **revise step N: <feedback>**. It updates the same uncommitted step, and you present it again.
     - **run the rest without review** → re-invoke with **approve step N, then run all remaining steps without review**.
   - Repeat until the implementer reports that all steps are committed and finalised.
   - **🔍 AI review and 🧪 manual test, side by side:** invoke the **`ticket-reviewer`** and **`ticket-tester`** subagents for `<TICKET-ID>`, **at the same time** if you can run subagents in parallel, otherwise one after the other. Present each result as soon as it arrives.
     - The reviewer reads the whole branch diff against the plan and writes `<repo>/.jarvis/<TICKET-ID>/review.md`: verdict, acceptance-criteria checklist, **must fix** and **should consider** findings.
     - The tester builds the app, drives it in the iOS Simulator with UI tests, and writes `<repo>/.jarvis/<TICKET-ID>/test.md` (✅ passed / ❌ failed / ⚪ not tested per acceptance criterion), with screenshots in `<repo>/.jarvis/<TICKET-ID>/test/screens/`.
     - Neither changes code. Skip one only if the user asked for no AI review or no testing.
   - **🛑 FINAL GATE — STOP HERE.** Present the review's must-fix findings and the test results first, then the commit list, full test-suite results, and the PR description at `<repo>/.jarvis/<TICKET-ID>/pr.md`. The user may edit it; it follows the repo's PR template if there is one.
     - **Warn clearly about any `TODO(author)` items** (such as Demo screenshots): the PR will be visible to the team as soon as it's opened.
     - Wait for an explicit go-ahead such as **"carry on"** before anything is pushed.
     - **fix the findings** (or any other changes) → re-invoke `ticket-implementer` with **the user reviewed the finished work and requests changes: address the findings in `<repo>/.jarvis/<TICKET-ID>/review.md` and any failures in `<repo>/.jarvis/<TICKET-ID>/test.md` (or the user's feedback). Implement them as an extra step and stop for review**, then continue with the step gate as above. After it finalises again, run the review and the test again before returning to the final gate.
     - **test it again** → re-invoke `ticket-tester` only.
3. **Phase 3 — 🚀 Publish:** once the user gives the go-ahead, invoke the **`ticket-pr-publisher`** subagent for `<TICKET-ID>`. It opens the PR **ready for review** (not a draft) and requests **🤖 Copilot** as a reviewer. Report the pushed commits, the PR URL, whether Copilot was requested, and any remaining `TODO(author)` items. Nothing is posted to Jira.
4. **Phase 4 — 💬 Respond to review comments (at most 2 rounds):**
   - **Wait for the review:** check every 30 seconds with `gh pr view <number> --json reviews,state,author`, for up to 15 minutes, until a review newer than the PR (or the last round) appears. Ignore reviews by the PR's own author: the replies posted in the previous round show up that way. If time runs out, ask the user whether to keep waiting or stop. If the PR is merged or closed meanwhile, go to phase 5.
   - **Triage:** invoke **`ticket-responder`** with mode **triage**, the PR number, round number and feedback file `<repo>/.jarvis/<TICKET-ID>/feedback.md`. It proposes **fix**, **decline** (with a reason) or **answer** for each unanswered comment, from Copilot and from people, and changes nothing.
   - **🛑 FEEDBACK GATE — STOP HERE.** Present the proposal. The user approves or asks for changes (re-invoke with mode **revise** and their feedback). Nothing is pushed or replied until they approve.
   - **Act:** re-invoke **`ticket-responder`** with mode **act**:
     - it makes the agreed fixes as **one commit for the round**, runs the tests, and pushes (never force-pushes);
     - it replies to every comment with the fixing commit or the reason, and resolves the threads it fixed;
     - in round 1 only, and only if it committed something, it requests another Copilot review.
     - In round 2, tell it not to request another review.
   - Repeat for the next round (at most 2 rounds), then tell the user the PR is ready for people to review and merge.
5. **Phase 5 — 🧹 Clean up after merge** (when the user asks, e.g. "clean up PROJ-123"):
   - Check `gh pr view <number> --json state`. Only continue if it's `MERGED` or `CLOSED`.
   - Tell the user what will be removed: everything in `<repo>/.jarvis/<TICKET-ID>/` except `plan.md`, `pr.md`, `review.md`, `test.md`, `feedback.md` and `jarvis.json`; the test build on the simulator (`xcrun simctl uninstall <UDID> <bundle id>`); and, if merged, the local branch.
   - You can't delete files or branches yourself (`rm` and `git branch -D` are blocked for the AI). Give the user the exact commands to run, or suggest `jarvis cleanup <TICKET-ID>`, which does all of it safely:
     - it keeps the branch if it has commits GitHub doesn't, or uncommitted changes;
     - it keeps the branch if the PR was closed without merging.
