# button.men

A modern, dark-mode-capable front end for [Button Men Online](https://www.buttonweavers.com), talking to the existing buttonweavers API.

How Button Men works, including its API, is defined by its source code: [buttonmen-dev/buttonmen](https://github.com/buttonmen-dev/buttonmen) (forked at [danlangford/buttonmen](https://github.com/danlangford/buttonmen)). button.men only displays and relays.

## How this repo works

The specs in [`openspec/`](openspec/) are the source of truth. Devs own the specs; an AI agent (currently the Copilot cloud agent) drafts and implements them.

**The usual way: one issue, one PR**

1. **File the idea:** new issue → **Idea** template. Rough is fine; put tech ideas you want considered under Suggestions.
2. **Get a spec draft:** assign the issue to Copilot with the **Assign agent** dialog (agent **OpenSpec**, base branch `main`). It opens a PR into `main` containing only `openspec/changes/<name>/`, and asks for your review. (`copilot-ready.yml` takes Copilot's PRs out of draft, since Copilot isn't allowed to.)
3. **Shape the spec:** edit it, or comment `@copilot …` until it reads right.
4. **Approve and implement:** comment `@copilot the spec looks great, implement it on this branch, following AGENTS.md "Implementing a spec change"`. The design, code, tests and archive arrive as more commits on the same PR. Anything it can't do becomes an [`owner-task`](../../issues?q=is%3Aopen+label%3Aowner-task) issue.
5. **Review and merge the PR** into `main`, which deploys. `main` never has specs that aren't built.

To review just the implementation, pick the commits after your approval comment in the PR's "Changes from" menu.

**Alternative: you write the spec**

Open a spec PR yourself from `spec/<name>` into `main` (edit `openspec/specs/` directly, or add `openspec/changes/<name>/`). Then open an issue "Implement OpenSpec change `<name>`", assign it to Copilot with `spec/<name>` as the **base branch**, and it stacks its own PR on yours. Merge its PR into your branch, then yours into `main` (or merge the stack).

The workflow itself is specified in [`openspec/specs/development-workflow/spec.md`](openspec/specs/development-workflow/spec.md). See [`AGENTS.md`](AGENTS.md) for the agent's rules.

## Develop

Needs Node 22+. Run `npm ci` to install the locked dependencies.

- `npm test` runs the tests.
- `npm run dev` serves the site at http://localhost:8787, relaying to the real buttonweavers.
- Pushes to `main` deploy to Cloudflare (`.github/workflows/deploy.yml`).


### Pull request previews

Open, reopened, and updated same-repository PRs targeting `main` automatically
deploy to `https://pr<number>.button.men`. The secretless **PR preview signal**
workflow wakes the trusted **PR preview** workflow on `main` via `workflow_run`.
The latter verifies the PR's repository, base, state and exact head commit with
GitHub before using trusted scripts and dependencies to build and deploy; it
never consumes artifacts or caches from the signal workflow. Fork PRs are not
deployed.

To revive a preview without a commit, use **Actions → PR preview → Run
workflow**, choose `main`, enter the PR number and select `deploy`. Select
`teardown` to remove it. A successful redeploy refreshes the 14-day expiration.
Closing or merging removes the preview; an hourly sweep also catches missed
close signals and expired previews. Preview changes never deploy production.

Both workflows must be present on `main` before this automation is active.

## The Button Men AI at /bot

[`/bot`](https://button.men/bot) serves [BMAIR](https://github.com/danlangford/bmai), the Button Men AI, which runs entirely in the visitor's browser. `public/bot/` is an unmodified copy of a published BMAIR web release, and `bot.lock.json` names the release and the checksum of every file. `npm test` checks the files against the lock. CI goes further: `node scripts/update-bot.js --verify` downloads the release the lock names and requires `public/bot/` to be exactly its contents. The Worker adds a policy to `/bot` responses that keeps the page away from the player's session.

To move to another release, run this and commit the result:

```shell
npm run update-bot -- 0.29.0
```

It installs the release only if it is immutable and its zip matches both GitHub's recorded digest and the release's `SHA256SUMS`. Otherwise it changes nothing. The updater and its tests need `unzip`, which macOS and most Linux systems include.
