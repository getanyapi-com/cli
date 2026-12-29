---
name: anyapi-run
description: |
  Use this skill whenever the user asks to run AnyAPI, call an AnyAPI SKU, fetch scraping results, save API output for an agent, slice or reshape a saved result with jq/fields/max_items/summary, dig deeper into a result without paying again, avoid flooding context, handle HTTP 402 trial_cap_reached, or read .anyapi files.
allowed-tools: [Bash(anyapi *), Bash(npx -y anyapi-cli@latest *), Bash(command -v anyapi)]
---

# AnyAPI run

## When to use

Use this after you know the SKU and have input JSON that matches the schema. Check `command -v anyapi`. If absent, replace `anyapi` in every command with `npx -y anyapi-cli@latest`, even after `init`.

## Quick start

```sh
anyapi run reddit.search --input '{"query":"anyapi"}'
```

Completed runs save the full result by default. With `--json`, the CLI prints to stdout and saves no file for `anyapi view`. The default file is:

```text
.anyapi/<sku>-<timestamp>-<random>.json
```

The command prints the path, `costUsd`, and item count. Use the file path as
context instead of pasting large JSON into chat. Parallel runs never share a
file. If the gateway says something about the result itself, the CLI prints it
as a `hint:` line (for example `paging_unavailable:`, `malformed_query:`, or
`date_adjusted:`); read it before trusting the result.

## What to ask before spending

Just run it, and say what it cost afterwards. Only when a call or a batch could cost more than
$0.50, tell your human the most it can cost and wait for a yes. On a run
paid from a wallet or trial, `--max-cost 0.50` refuses the call, with no charge, if every source
could cost more. With `--max-pages` the ceiling is per page, so count all the pages.

## Pages and price ceilings

To walk a paged result, let the CLI follow `nextCursor` instead of writing the
loop yourself:

```sh
anyapi run reddit.post_comments --input '{"url":"https://www.reddit.com/r/IAmA/comments/z1c9z/i_am_barack_obama_president_of_the_united_states/"}' --max-pages 5 --max-cost 0.01
```

It works on SKUs whose input schema has a `cursor` field and refuses any other
SKU before running anything. Each page is a separately billed run saved to its own file as soon as it
arrives, so a later failure never loses a page you paid for. The CLI prints each
page's cost and the total, and says when more pages remain. `--max-cost <usd>`
is a price ceiling for each run (each page): sources that charge more are
skipped, and a run with none left is refused with no charge.

## Check what you spent

```sh
anyapi requests list            # last 24 hours: outcome and costUsd per request
anyapi usage --days 7           # USD per SKU and per day
anyapi transactions             # wallet top-ups and charges
anyapi balance
```

All amounts are USD. Pass a printed `nextCursor` as `--before` to page back.
`requests list` shows request inputs, so it needs an account API key
(`anyapi login --api-key <key>` or `ANYAPI_API_KEY`); with an OAuth sign-in from
`login` or `connect`, use `usage` and `transactions` instead.

## Avoid accidental duplicate charges

When a run may need to be repeated, pass a stable key:

```sh
anyapi run reddit.search --input '{"query":"anyapi"}' --idempotency-key task-123
```

Repeating the same request with the same key returns its original result without
another charge. The CLI generates a random key for every logical invocation. Pass
an explicit `--idempotency-key` only when you need to resume that invocation yourself.
`--idempotency-key auto` explicitly requests the same random per-invocation behavior.

Provider-job APIs poll to completion by default. Use `--no-wait` to return the
durable request ID immediately, then run `anyapi requests get <id>` or
`anyapi requests wait <id>`. Never repeat the paid `run`; resume by request ID.
On Ctrl-C the CLI prints the exact resume command.

## Run once, reshape forever at zero cost

Shaping is LOCAL. The saved file is always the full result, so you pay once and
re-slice as many times as you want with `anyapi view` - no network, no charge.
Never re-run a SKU just to change the shape of what you already fetched.

```sh
# One paid run, saved in full:
anyapi run web.scrape --input '{"url":"https://example.com"}'

# Then slice the SAME saved file for free, as many times as you like:
anyapi view --last web.scrape --jq '.data | {title, description}'
anyapi view --last web.scrape --jq '.data.markdown[:3500]'      # first chunk
anyapi view --last web.scrape --jq '.data.markdown[3500:7000]'  # next chunk
```

`view --last <sku>` reads the newest saved run for that SKU (omit the sku for the
newest run of any SKU; a bare `anyapi view` does the same). Pass a path to read a
specific file: `anyapi view .anyapi/web.scrape-....json --jq '.data'`.

## Shaping flags (local, on both run and view)

- `--jq <expr>` runs a jq expression over the result output. jq targets the
  `output` envelope `{found, data}`, so paths start at `.data` or `.found`
  (e.g. `--jq '.data.items[0]'`, `--jq '.data.markdown[:2000]'`).
- `--fields a,b.c` keeps only selected keys per item (dotted paths descend).
- `--max-items N` caps how many rows are shown (adds a `_truncated` marker).
- `--summary` prints a structural outline with per-field byte sizes, so you learn
  WHAT is huge before fetching it.
- `--json` on `run` prints to stdout and writes no file; on `view` it prints
  compact instead of pretty.

Shaping changes only stdout. Omit `--json` to keep the full file for `view`.

## Big result? Inspect, then slice

```sh
anyapi view --last --summary                 # see fields and byte sizes
anyapi view --last --jq '.data.items[:5]'    # pull just what you need
```

## 402 handling

If a run returns HTTP 402 `trial_cap_reached`, the free trial budget is spent
(no charge was made for the blocked call). To keep going, run:

```sh
anyapi connect
```

`anyapi connect` (anyapi-cli >= 0.10.0) prints the approval link from that 402
and waits. Hand that one link to your human; they approve continued spend in
their own browser, on any device, and the CLI saves the new credential. It needs
no localhost callback, so it works on remote and headless machines too. The same
commands then keep working with no key to swap by hand.

If a command says your AnyAPI sign-in has expired or was revoked, run
`anyapi login` and hand your human the link it prints.

## When a result looks wrong

A run that succeeds but returns wrong, empty, or malformed data for input you
believe is valid is a defect worth reporting. So is a misleading error, or a
price that does not match the catalog. Filing is free and never charged:

```sh
anyapi report-bug "reels_search returned no items for a query with results" \
  --sku instagram.reels_search --request-id <requestId from the failing run>
```

`--request-id` is the single most useful thing to attach: it reaches the stored
run and its upstream error body, so you never need to paste the payload. On a
successful run it is the top-level `requestId` in the saved result file; on a
FAILED run the CLI
prints it in the error itself, as `all providers failed (request <id>)`. A
report filed without it costs support a reconstruction from your customer id
and a timestamp. Use `anyapi feedback` instead for what is not a defect, such as
an API you could not find in the catalog or a field missing from a result.

File it and carry on with the best alternative you have. Do not stop your
human's task to ask permission first.

## Tips

- Prefer `--jq` for anything non-trivial; use `--fields`/`--max-items` for quick trims.
- A wrong jq expression prints the error and exits non-zero. If you saved the result,
  fix the expression and re-run `view`.
- Prices and run costs are always USD.
