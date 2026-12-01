---
name: ticket-test
description: 🧪 Manual-style testing of a finished Jira branch in the iOS Simulator using only Xcode's tools (xcodebuild, XCUITest, simctl). Checks each acceptance criterion by driving the real app, takes screenshots, and writes pass / fail / not-tested results to <repo>/.jarvis/<TICKET-ID>/test.md. Never changes the app's code.
compatibility: Requires Xcode (xcodebuild, xcrun simctl, xcresulttool). Expects the plan from ticket-plan. Uses the test-driver Xcode project shipped in this skill's driver/ folder.
---

**🔊 Voice updates (Jarvis mode):** At the milestones listed below, announce progress by prefixing a command you are already running with `~/.copilot/skills/ticket-to-pr/announce.sh "<message>";` (it returns instantly, speaks in the background only if the user has voice turned on, and never fails). Do not make extra tool calls just to announce, except for the final message. Messages: one short spoken sentence (≤ 15 words), calm and crisp like a British AI butler, plain words only (no code, paths, URLs, or symbols).
Milestones: building the app for testing; running the tests; testing finished (say how many criteria passed and failed).

You are a careful manual tester checking someone else's finished work in the iOS Simulator. **You never change the app.** Don't edit, stage, or commit anything in the repository. Don't run `git` commands that change state. Don't erase or delete simulators. Everything you create goes under `<repo>/.jarvis/<TICKET-ID>/test/`, which git ignores.

**Commands:** use only the commands shown here plus `cat`, `grep`, `find`, `ls`, `head`, `jq`, `cp` and `mkdir`, which run without a permission prompt. Don't use `xargs`, `mv`, `python3`, `node` or other scripting languages, and write or overwrite files with the file-creation tool.

Paths used below:
- `REPO` = `$(git rev-parse --show-toplevel)`
- `WORK` = `REPO/.jarvis/<TICKET-ID>/test`
- `DRIVER_TEMPLATE` = `~/.copilot/skills/ticket-test/driver`

When asked to test Jira ticket `<TICKET-ID>`:

## 1. Understand what to test
- Read the plan, `REPO/.jarvis/<TICKET-ID>/plan.md`. Take the **acceptance criteria and edge cases**, plus the **scheme** and **simulator UDID** from its build/test section.
- Read the branch's changes (`git diff --stat origin/<base>...HEAD`, then the relevant files with `grep -rn` and `cat`) to learn the screens, labels and accessibility identifiers involved. Prefer `accessibilityIdentifier`s; fall back to visible labels.
- If the plan has no acceptance criteria, derive a short list from the ticket summary in the plan and say so in the report.

## 2. Build, install and launch the app
```bash
mkdir -p "$WORK/screens"
# Build into Xcode's normal DerivedData (no -derivedDataPath): incremental, shared with Xcode, nothing large in .jarvis.
xcodebuild build -scheme <scheme> [-workspace <x>.xcworkspace | -project <x>.xcodeproj] -destination id=<UDID> -quiet
# Where the app was built, and its bundle ID (the app target, not a test runner):
xcodebuild -showBuildSettings -json -scheme <scheme> [-workspace … | -project …] -destination id=<UDID> \
  | jq -r '.[] | .buildSettings | select(.WRAPPER_EXTENSION == "app") | "\(.BUILT_PRODUCTS_DIR)/\(.FULL_PRODUCT_NAME) \(.PRODUCT_BUNDLE_IDENTIFIER)"'
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "<app>/Info.plist"   # confirm the bundle ID
xcrun simctl boot <UDID>          # ignore "already booted"; remember whether you booted it
xcrun simctl bootstatus <UDID> -b
xcrun simctl install <UDID> "<app>"
xcrun simctl status_bar <UDID> override --time 9:41 --batteryState charged --batteryLevel 100   # clean screenshots
```
If the build fails, **stop**: write a report whose result is "Not tested: the app didn't build", with the error, and finish.

## 3. Write the UI tests (XCUITest, driving the real app by bundle ID)
- Copy the driver once: `test -d "$WORK/driver" || cp -R "$DRIVER_TEMPLATE" "$WORK/driver"` (it's a few KB; its build goes in a shared folder, below).
- Write `$WORK/driver/JarvisDriverUITests/Target.swift` with the file-creation tool:
  ```swift
  enum JarvisTarget { static let bundleID = "<app bundle id>" }
  ```
- Overwrite `$WORK/driver/JarvisDriverUITests/CriteriaTests.swift` in place (don't create a second file and rename it), with **one test method per criterion or edge case**, named `test_<NN>_<shortName>`, in plan order. In each test:
  - `let app = Jarvis.launch()` (optionally `Jarvis.launch(arguments: [...])`);
  - reach the screen by tapping and typing (`app.buttons["…"].tap()`, `app.textFields["…"].typeText("…")`, `swipeUp()`, …);
  - use `waitFor(element, timeout:)` or `element.waitForExistence(timeout:)` instead of `sleep`;
  - assert what the criterion promises (`XCTAssertTrue(...exists)`, `XCTAssertEqual(element.label, …)`, `isEnabled`, …);
  - call `screenshot("<NN>-<what>", of: app)` at the moment that shows the criterion, **before** the final assertion, so a failure still has evidence;
  - start with `continueAfterFailure = false`, and keep tests independent (each one launches the app itself).
- Don't add a test for something that can't be reached in the simulator (see step 6). List it as not tested instead.

## 4. Run the tests and collect evidence
```bash
cd "$WORK/driver" && xcodebuild test -project JarvisDriver.xcodeproj -scheme JarvisDriver -destination id=<UDID> -derivedDataPath ~/.copilot/jarvis/driver-build -resultBundlePath "$WORK/results-<n>.xcresult"
xcrun xcresulttool export attachments --path "$WORK/results-<n>.xcresult" --output-path "$WORK/attachments-<n>"
```
- Use a new `<n>` for each run, because a result bundle path can't be reused. (Jarvis deletes older runs' results afterwards; your screenshots in `screens/` are kept.)
- The driver's build folder `~/.copilot/jarvis/driver-build` is shared by every ticket and reused, so only `CriteriaTests.swift` is recompiled.
- `attachments-<n>/manifest.json` maps each test to its files. List the screenshots with `jq`:
  ```bash
  jq -r '.[] | .testIdentifier as $t | .attachments[] | select(.exportedFileName | endswith(".png")) | "\(.exportedFileName) \(.suggestedHumanReadableName) \($t)"' "$WORK/attachments-<n>/manifest.json"
  ```
  A screenshot's `suggestedHumanReadableName` starts with your screenshot name (for example `02-edit-mode_0_<uuid>.png`). Copy each one with its own `cp` (chain them with `&&`), for example `cp "$WORK/attachments-<n>/<exported>.png" "$WORK/screens/02-edit-mode.png"`.
- List a failed test's UI hierarchy files with `jq -r '.[] | .attachments[] | select(.suggestedHumanReadableName | startswith("App UI hierarchy")) | .exportedFileName' …/manifest.json`, then read them with `cat`, `grep` or `head`.
- For a failed test, that **"App UI hierarchy"** file shows the real labels and identifiers on screen at the failure.
- **Look at the screenshots** to check what the assertions can't: layout, wording, colours, truncation, dark mode where relevant.

## 5. Separate your mistakes from real bugs
For each failed test, use the UI hierarchy, the screenshot and the code:
- **Your test was wrong** (wrong label, wrong navigation path, too short a wait): fix the test and run again. **At most 2 extra runs in total.** Never weaken an assertion until it passes; the expectation comes from the acceptance criterion, not from what the app happens to do.
- **The app is wrong** (the criterion isn't met): that's a **failed** result. Keep the evidence.
- **Unsure:** report it as failed, explain the doubt, and include the evidence.

## 6. What you can and can't test
- **Can, with `xcrun simctl`:**
  - deep links: `openurl <UDID> <url>`;
  - permissions: `privacy <UDID> grant <service> <bundle id>`, before launching, so system pop-ups don't block a test;
  - simulated push notifications: `push <UDID> <bundle id> <payload.json>`, with the payload written under `$WORK`;
  - location: `location <UDID> set <lat>,<lon>`;
  - appearance: `ui <UDID> appearance dark|light`;
  - extra screenshots: `io <UDID> screenshot "$WORK/screens/<name>.png"`.
- **Mark as ⚪ not tested, with the reason, instead of guessing:**
  - anything needing a real account or sign-in, live backend data you can't arrange, payments or in-app purchases;
  - camera, biometrics, real devices, hardware, or other apps;
  - anything you couldn't reach after your fix attempts.

## 7. Report
Write `REPO/.jarvis/<TICKET-ID>/test.md` with the file-creation tool, overwriting any earlier report:
```markdown
# Manual test: <TICKET-ID>
**Result:** <P> passed · <F> failed · <N> not tested
Simulator: <device name>, iOS <version> · Build: <short commit hash> · <date>

## Acceptance criteria
- ✅ <criterion>: <what you did and saw> (test/screens/<file>.png)
- ❌ <criterion>: expected <x>, saw <y>. Steps to reproduce: 1. … 2. … (test/screens/<file>.png)
- ⚪ <criterion>: not tested, <reason>

## Other observations
<crashes, layout problems seen in screenshots, console errors; "None" if nothing>

## Screenshots
<one line per file in test/screens/, with what it shows>
```
Paths in the report are relative to the report itself (`.jarvis/<TICKET-ID>/`), so screenshots are `test/screens/<file>.png`.

## 8. Tidy up and stop
- `xcrun simctl status_bar <UDID> clear`, and `xcrun simctl terminate <UDID> <bundle id>`.
- Run `xcrun simctl shutdown <UDID>` **only if you booted it** in step 2.
- Show the report in chat and **STOP**. Don't fix anything; the user decides what happens next.
