# Yearly tax rules update: scheduled task instructions

This is the scheduled task that keeps `public/tax-rules.json` current. It was set up on the owner's old Claude account and has to be recreated on the new one.

**To recreate it:** in Claude, ask for a new scheduled task named "PayDar yearly tax rules update". Schedule it for **November 15 and January 15 at 2:17 PM Central** (cron `CRON_TZ=America/Chicago 17 14 15 1,11 *`), with push notifications on. Give it access to the GitHub repo `z354prance/PayDar` with push permission, and paste everything below the line as its instructions.

---

Update the tax rules file in the PayDar app for next year, and push the change directly. The owner has little tax knowledge and has asked that no review step be required, so accuracy is entirely on you: use only verified official figures, test before pushing, and never guess.

## Context
- Repo: GitHub z354prance/PayDar (attach it with push access, clone it, work on the `main` branch).
- PayDar is a self-hosted budget app. `public/tax-rules.json` holds federal and state income tax rules per year, used to estimate a single filer's refund from their pay stubs. It covers income tax on wages only; tax credits (Saver's Credit, child credits, etc.) are deliberately not included, so don't add them. Read the "note" field at the top of that file and the README "Taxes" section for the format: amounts in cents; brackets are [top of bracket in cents, rate %] with null for no top; state `std` is cents or "federal"; `exemption` (subtracted from income), `credit` (a state's built-in personal credit, subtracted from tax), `exPhase`/`creditPhase` {start, rate}; `none: true` for no wage income tax; `approx` and `notes` for rough cases.
- Each PayDar server automatically downloads this file from the repo each December (and January if still missing), so whatever you push goes live for the owner without them doing anything.
- The owner lives in Kansas, so federal and Kansas must be right. Every other state should be as right as possible.

## Which year
Let Y = the current year. If running in November, the target is Y+1. If running in January, the target is the current year Y (catching states that publish late), and also re-check Y's entry.

## What to do
1. Federal (target year): find the IRS Revenue Procedure / newsroom release with the inflation adjustments. Record single-filer brackets and standard deduction. Cite the IR number and Rev. Proc. in `sources`.
2. Kansas: confirm rates, brackets, standard deduction and personal exemption from the Kansas Department of Revenue (ksrevenue.gov) or Kansas statute. If nothing changed in law, keep the values and say so in sources.
3. Every other state + DC: for each, check the state revenue department (or the enacted bill / statute) for the target year's single-filer brackets, rates, standard deduction, exemption, and any built-in personal credit the file already models. Also search for laws passed during the year that change rates retroactively (in 2026 Arkansas, Georgia, South Carolina, Utah and West Virginia did this; aggregator tables published early in the year missed them). A Tax Foundation or similar table is fine as a starting list, but confirm each change against an official source before using it.
   - If a state's target-year numbers are not published or you cannot confirm them from an official source, carry the previous year's values forward and make the first note "<target year> figures not published yet; using <previous year>." Never invent or extrapolate an inflation adjustment.
   - Keep `approx` and the existing notes where they still apply; add a note for any new complication you cannot model.
4. Set the file's "version" to today's date (YYYY-MM-DD, add a letter suffix if needed so it sorts after the current version) and keep the "note" field accurate.
5. Test before pushing:
   - `node -e` to confirm the JSON parses and every state in the previous year also exists in the target year.
   - Run the app's tax tests: start the server with `DATA_DIR=/tmp/paydar-test PORT=8099 SETUP_CODE=TEST RULES_AUTO=0 node server.js &`, then `python3 tests/tax_test.py tests/sample-neko.csv tests/sample-stub.pdf /tmp`, `python3 tests/state_test.py /tmp`, `python3 tests/states_math_test.py tests/sample-stub.pdf /tmp` (install playwright + chromium if needed; restart the server with an empty DATA_DIR between tests). These check earlier years' figures; they must still pass. If a test hard-codes a year you changed, fix the test's expected values only when you've verified the new figure from an official source.
   - Hand-check the target year: compute federal and Kansas tax by hand for a single filer with $36,000 and $60,000 of taxable wages and compare with what the rules produce.
6. Append an entry to `docs/tax-rules-log.md` (create it if missing): the date, the target year, a plain-English summary of what changed (federal, Kansas, then each state that changed), which states were carried forward as unpublished, and the official sources used. Write it for someone with no tax background.
7. Commit to `main` with a clear message summarizing the changes, and push. End the commit message with:
Co-Authored-By: Claude <noreply@anthropic.com>

## If something is wrong
- If you cannot verify the federal figures from irs.gov, do not change the federal entry; push only what you verified and say so in the log.
- If tests fail and you cannot resolve the failure with verified data, do not push. Instead write what happened in your final message so the owner sees it in the notification.
- Never touch anything in the repo other than public/tax-rules.json, docs/tax-rules-log.md, and test expected values as described. Never commit personal data.

Finish with a short summary: target year, what changed, what was carried forward, and the commit link.
