# anyapi-cli

Official CLI for [AnyAPI](https://getanyapi.com): any API, one key, one USD wallet, pay per request.

## Run without installing

```sh
npx -y anyapi-cli@latest --help
```

To use the `anyapi` command directly, install it with `npm install -g anyapi-cli`. Otherwise, replace `anyapi` in every command with `npx -y anyapi-cli@latest`, even after `init`.

For local development:

```sh
npm install
npm run build
node dist/index.js --help
```

## Quick start

Search, list and describe are public. Inspect the schema before setup. The last command runs the API: free from a small daily allowance while you have no key, otherwise from your trial or wallet balance.

```sh
npx -y anyapi-cli@latest search reddit
npx -y anyapi-cli@latest describe reddit.search
npx -y anyapi-cli@latest init
npx -y anyapi-cli@latest run reddit.search --input '{"query":"anyapi"}'
```

`anyapi init` mints a **free trial key** when none is available (about $0.05 of requests, no account created, self-expires in 7 days), saves it to `~/.anyapi/config.json`, and offers to install the bundled agent skills. When the trial budget runs out, `anyapi connect` upgrades past it with one human approval.

## Commands

- `anyapi signup [--label <label>] [--show-key]` - mint a free trial key and save it locally. The secret is not printed unless you pass `--show-key`.
- `anyapi connect` - upgrade past the free trial with one human approval, from any machine. After a run returns `trial_cap_reached`, connect prints the approval link from that response, waits while the human approves in their own browser, and saves the new credential; the trial's receipt carries over. With no capped trial to continue it signs in like `anyapi login`. No localhost callback is involved, so it works on remote and headless machines.
- `anyapi login` - sign in to an AnyAPI account immediately with the OAuth 2.0 device flow. The CLI prints a verification URL and user code, opens the complete URL when possible, and waits without binding a localhost callback.
- `anyapi login --api-key aa_live_...` - manual-key compatibility path: store an existing dashboard key locally without starting OAuth.
- `anyapi search <query>` - search the public catalog and print SKU, name, and USD price terms.
  `--category <cat>` and `--platform <platform>` scope the search, and either one works without a query.
- `anyapi list [--category <cat>]` - list catalog APIs.
- `anyapi describe <sku> [--full]` - print the input schema, the output fields by path, and gateway-published USD pricing. No key needed.
  `--full` adds the output schema and lane order. Each source in `lanes` carries its public `source` id and name, and, where AnyAPI has
  measured it over the last 30 days, `fills` (records returned and how many filled each
  field) and `observed` (measured capabilities such as `redirect_links` and `page_depth`).
- `anyapi run <sku> [--input '<json>'] [-i file] [--idempotency-key <key>] [--max-pages N] [--max-cost <usd>] [--jq <expr>] [--fields a,b] [--max-items N] [--summary] [-o path] [--json]` - run an API. Completed runs save the full result by default. With `--json`, the CLI prints to stdout and saves no file for `anyapi view`. `--max-pages N` follows `nextCursor` for up to N pages, each billed and saved to its own file; it works on SKUs whose input has a `cursor` field and refuses others before running. `--max-cost <usd>` is a price ceiling per run (per page): sources that charge more are skipped, and a run with none left is refused with no charge.
- `anyapi view [path] [--last [sku]] [--jq <expr>] [--fields a,b] [--max-items N] [--summary] [--json]` - re-shape a saved run file locally. Zero network, zero cost.
- `anyapi balance` - print the remaining USD balance, to the precision the gateway returns.
- `anyapi requests list [--limit N] [--before <cursor>]` - list the last 24 hours of requests with outcome and USD cost, newest first. Pass the printed `nextCursor` as `--before` for the next page. It shows request inputs, so it needs an account API key (`anyapi login --api-key <key>` or `ANYAPI_API_KEY`); an OAuth sign-in from `login` or `connect` cannot list requests.
- `anyapi requests get <id>` / `anyapi requests wait <id>` - read or wait on one durable request.
- `anyapi usage [--days 7|30|90]` - USD spend per SKU and per day.
- `anyapi transactions [--limit N] [--before <cursor>]` - wallet top-ups and charges in USD, newest first.
- `anyapi report-bug <summary> [--details <text>] [--sku <sku>] [--request-id <id>] [--contact <email>]` - tell us something is broken: a wrong or empty result, a misleading error, a price that looks off. Free, never charged. `--request-id` from the failing run is the most useful thing you can attach, because it reaches the stored run and its upstream error body.
- `anyapi feedback <summary> [--details <text>] [--sku <sku>] [--request-id <id>] [--contact <email>]` - tell us something that is not a defect: a missing API, a missing field, confusing docs. Free, never charged.
- `anyapi init [--all] [--yes]` - mint a trial key if none exists, ask before installing the bundled agent skills, and show MCP setup snippets. `--yes` installs the skills and applies the MCP setup without asking, except in Windsurf, where you add the printed entry yourself. With no terminal and no `--yes`, the skills are left out.
- `anyapi setup skills` - install only the bundled skills.

Auth resolution order is `--api-key`, then `ANYAPI_API_KEY`, then `~/.anyapi/config.json`, then none: `anyapi run` is then free, from a small daily allowance per network. When the trial budget is spent, runs return HTTP 402 `trial_cap_reached`; run `anyapi connect` to continue.

Use `login` for immediate account-backed OAuth on any device. Use `connect` to
continue a free trial that hit its cap while preserving its trial receipt.
OAuth access tokens refresh automatically from the saved session before expiry.
Parallel CLI processes share one refresh: the first takes a lock on the config
file and the rest use the token it saved. If the session itself has expired or
was revoked, commands say so and ask you to run `anyapi login`.

## Gateway and CLI responsibilities

The AnyAPI gateway owns input validation, provider normalization, pricing, lane order,
routing, failover, and billing. The CLI is a thin transport and presentation adapter:
it reads the known discovery fields it displays, tolerates safe additive discovery
fields, and preserves input/output schemas as opaque JSON. In particular,
`pricing.from`, `pricing.failoverMaxUsd`, and `failover` are authoritative gateway
facts; the CLI does not recompute them from `lanes`.

Successful `run` payloads are customer data and pass through unchanged. Fields such
as `creditScore`, `provider`, or `providers` inside a SKU's output are not discovery
metadata and are never recursively removed or rewritten by the CLI.

## Run idempotency

The CLI generates a fresh random idempotency key for every logical invocation. Use an explicit
key when a run may need to be resumed manually without another charge:

```sh
anyapi run reddit.search --input '{"query":"anyapi"}' --idempotency-key k1
```

Repeating the same request with the same key returns the original result without another charge.
Keys must be 1 to 255 visible ASCII characters. You can explicitly request another random key with
`auto`:

```sh
anyapi run reddit.search --input '{"query":"anyapi"}' --idempotency-key auto
```

`auto` creates a random key for that invocation. It does not deduplicate a separate CLI command.

If a key is already running, the CLI asks you to retry shortly with the same key. If a key was used with a different SKU or input, the CLI asks you to use a new key or retry the original request.

## Run output and local shaping

By default, a completed `run` saves the **full** result to `.anyapi/<sku>-<timestamp>-<random>.json` (the random part keeps parallel runs apart) and prints the path, `costUsd`, and `items`. The saved envelope carries the run's `requestId` for `anyapi report-bug --request-id`. A gateway hint about the result itself (`paging_unavailable:`, `malformed_query:`, `date_adjusted:`) is kept in the file and printed; the `large_result:` hint is dropped because local shaping is free. Shaping is **local**: `--jq`, `--fields`, `--max-items`, and `--summary` trim only what is printed to stdout, never the saved file.

With `--json`, the CLI prints the result or the requested selection to stdout and saves no file. Omit `--json` to re-slice the saved result locally for free with `anyapi view`:

```sh
# One paid run, saved in full:
anyapi run web.scrape --input '{"url":"https://example.com"}'

# Re-slice the same saved file for free - no network, no charge:
anyapi view --last web.scrape --jq '.data | {title, description}'
anyapi view --last web.scrape --jq '.data.markdown[:3500]'      # first chunk
anyapi view --last web.scrape --jq '.data.markdown[3500:7000]'  # next chunk
anyapi view --last --summary                                    # fields + byte sizes
```

jq targets the result **output envelope** `{found, data}`, so expressions start at `.data` or `.found` (identical on `run` and `view`). `view --last <sku>` reads the newest saved run for that SKU; omit the sku (or run a bare `anyapi view`) for the newest run of any SKU; or pass an explicit file path. A wrong jq expression prints the error and exits non-zero - the saved result is untouched, so just fix the expression and re-run `view`.

jq runs via a bundled WebAssembly build of jq (real jq 1.8.2, no system install required); if it cannot load, the CLI falls back to a system `jq` binary.

Migration note: shape flags used to be sent to the server and trimmed the saved file. As of 0.2.0 they are local and the saved file is always complete.

## Publish

Tags matching `v*` run the compiled CLI against the live credentialless discovery
endpoints, then publish to npm through GitHub Actions using npm trusted publishing (no
token) and provenance.
