# Review Remediation — Replacement Bounds and Form-Wiring Retry Trigger

**Date:** 2026-12-17
**Scope:** Full-repository review at `HEAD 0a0d1bc` (`5.0.2`).
**Goal:** Implement every confirmed finding from the review, add regression
coverage, and keep the existing suite and package build green.

## Findings and fixes

### 1. Replacement-size pre-check is bypassed for non-string, non-RegExp searches (medium/high)

`evaluateSafeExpression` only ran the new `$'`/`` $` `` growth check when
`isGlobalRegExpSearch(search)` returned a boolean. That helper returns `null`
for any non-RegExp value, so numeric/boolean/boxed/other search arguments skip
the pre-check even though `String.prototype.replace`/`replaceAll` coerce them
to strings. For example:

```ts
// viewModel: { text: '1'.repeat(10000) }
'$vm().text.replaceAll(1, "$\'")'
```

bypasses the check and allocates the quadratic result before the post-call
length check runs.

- Treat every non-RegExp search as a coerced string and apply the same growth
  bound (using an exact length for string searches and a conservative bound for
  other primitives/objects).

### 2. The growth bound underestimates expanded/literal replacements and skips non-special RegExp replacements (medium)

Two gaps remained in the bound:

- When `$'`/`` $` `` expansion was present, `growthPerMatch` was just
  `sourceLength`, ignoring the replacement's literal characters and any
  additional expansion tokens (e.g. `"$'".repeat(10000)` or
  `"$'" + "x".repeat(20000)`).
- RegExp replacements without `$'`/`` $` `` skipped the pre-check entirely;
  the post-call result-length check only ran after the allocation could already
  exhaust memory (e.g. a global RegExp replacing with a large literal string).

- Compute a conservative maximum expanded replacement length per match,
  accounting for literal text and every `$` substitution token, then apply the
  growth check to both string and RegExp searches (global RegExp bound by
  `sourceLength + 1` matches; non-global by `1`).
- Keep common large non-expanding replacements (such as `/a/g` with `"-"` on a
  60 000-character source) allowed.

### 3. Form-wiring retry only runs on `ngOnChanges` (low)

`rewireFormIfNeeded()` is only invoked from `ngOnChanges`. Removing the
blocking control from the existing `FormGroup` does not itself trigger
`ngOnChanges` when no component input reference changes, so the retry never
happens until some unrelated input changes.

- Add `DoCheck` handling that re-checks a recorded blocker and, when it has been
  removed/replaced, triggers the existing update flow (guarded so it is only
  scheduled once until the async update completes).

## Tests

- `safe-expression.spec.ts`
  - numeric (coerced) search arguments cannot bypass the replacement growth
    bound;
  - repeated `$'`/`` $` `` tokens and long literal replacements are rejected
    before allocating;
  - non-special RegExp replacements with large literal growth are rejected;
  - existing short/literal RegExp replacement test stays green.
- `fg-dynamic.component.spec.ts`
  - a rejected flat bind is retried when the conflicting control is removed
    even without any input change (via `DoCheck`);
  - existing blocker-stability and input-triggered retry tests stay green.

## Verification

- `npm run test -- --no-watch`
- `npm run build`
- `README.md` and `projects/fg-dynamic-component/README.md` remain byte-identical.
