# SoMAp: rules for Claude

Read AGENTS.md as well. Its project rules apply too.

## Shipping changes (the director never clicks on GitHub)

`main` only accepts pull requests. Claude ships every change itself with the GitHub CLI
(`C:\Program Files\GitHub CLI\gh.exe`, logged in as MNYOREJ):

1. Work on a branch, not on main. Commit after each change.
2. Run all tests: `node --test tests/*.test.cjs` and, in `sms-worker`, `npm.cmd test`.
3. 2026 proof: take the finance.html snapshot for 2026 on `origin/main` and on the branch
   (`node tests/finance-page-snapshot.cjs --root <dir> --cache <dir> --year 2026 --out <file>`,
   then `--compare a.json b.json`). The comparison must say IDENTICAL.
4. `git push -u origin <branch>`, then `gh pr create --fill --base main`, then
   `gh pr merge --merge --admin --delete-branch`. The director approved the admin override
   (2026-12-13) because the rule on main needs 2 reviews and nobody else can give them.
   Use it only after step 2 passes and step 3 says IDENTICAL. Never change the rule itself.
5. If the Worker changed, deploy it from `sms-worker` with `npx.cmd wrangler deploy`.
6. Confirm the change is live: fetch a new or changed file from https://somapv2i.com
   (GitHub Pages takes a few minutes).

## Safety (always)

- Never change repo or org settings, rules, members or secrets. (One approved exception, done
  2026-12-13: mbughuni set to read on somapappv1. He stays in SoMApHQ; MNYOREJ is the only admin.)
- Never force-push. Never delete main, tags, or any branch except the one just merged.
- Never merge if any test fails or the 2026 proof changes.
