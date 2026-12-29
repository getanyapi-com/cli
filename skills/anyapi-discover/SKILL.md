---
name: anyapi-discover
description: |
  Use this skill whenever the user asks to find an API, search AnyAPI, list data APIs, choose a scraping API, inspect an AnyAPI schema, describe a SKU, compare APIs, discover catalog endpoints, or decide which AnyAPI SKU to run.
allowed-tools: [Bash(anyapi *), Bash(npx -y anyapi-cli@latest *), Bash(command -v anyapi)]
---

# AnyAPI discover

## When to use

Use this before running an unknown task. Search or list first, then describe the chosen SKU so inputs match the schema.

## Quick start

Search, list and describe are public. You can use them before `init`. Check `command -v anyapi`. If absent, replace `anyapi` in every command with `npx -y anyapi-cli@latest`, even after `init`.

```sh
anyapi search "reddit posts"
anyapi search --platform reddit
anyapi list --category social
anyapi describe reddit.search
```

## Discovery loop

1. Search by user intent.
2. Pick the closest SKU.
3. Describe the SKU.
4. Build input JSON from the input schema.
5. Run only after the schema is clear.

Just run it, and say what it cost afterwards. Only when a call or a batch could cost more than
$0.50, tell your human the most it can cost and wait for a yes.

## Key options

- `anyapi search <query>` uses the dedicated ranked discovery search.
- `anyapi search --category <cat> --platform <platform>` scopes the search. Any
  non-empty combination of the query, `--category` and `--platform` works, so a
  scope with no query lists every API on that platform or in that category.
- `anyapi list --category <cat>` narrows by category.
- `anyapi describe <sku>` prints the input schema, the output fields and USD pricing. It needs no key.
- Search and list show names, SKUs and prices. Describe returns the full offer nested under `pricing`.
- `outputFields` names each output field by path. `data.items[].title` is
  `--jq '.data.items[].title'` or `--fields title` on a run.
- `anyapi describe <sku> --full` adds the output schema and each source under `lanes`, with its
  `source` id (the value the `source` input accepts) and, when measured, `fills` (per field, how
  many of the records it returned over 30 days filled that field) and `observed` (for example `redirect_links`: answers that
  held a Google redirect link instead of the destination; `page_depth`: answers found with
  results, per page range). Use them to pick a source for the fields you need.
- Treat `pricing.from`, `pricing.failoverMaxUsd`, lane order, and `failover` as
  authoritative facts published by the AnyAPI gateway.
- Do not derive pricing or failover from the lane list, and do not reject discovery
  because those fields have relationships you did not expect.

## Tips

- Prefer exact SKU names from search output.
- If several SKUs match, describe the cheapest useful one first by reading the USD price terms.
- Do not infer hidden providers. The provider shown to users is AnyAPI.
