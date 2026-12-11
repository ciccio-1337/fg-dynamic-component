# Review Remediation — Expression Results, Regex Replace and Form Rewiring

**Date:** 2026-12-11
**Scope:** Full-repository review at `HEAD dd538c0` (`5.0.1`, working tree clean).
**Goal:** Implement every confirmed finding from the review, add regression
coverage, and keep the existing suite and package build green.

## Findings and fixes

### 1. Deep expression-result validation rejects accessor properties (medium)

`assertSafeValueDeep()` (`safe-expression.ts`) fails the whole expression when
any plain object in the result has an accessor property. The walk never invokes
accessors and the interpreter's `readMember()` already refuses to read them, so
a view model such as `{ user: { get fullName() { … } } }` returned by `$vm()`
(or `$vm().users`) is silently replaced with `undefined` for an input/attribute.

- Skip accessor properties instead of failing; they are not traversed and are
  never invoked. Data properties (including nested host objects) keep being
  checked.
- Keep the depth (32) and node (100 000) limits, but document them.

### 2. `$'` / `` $` `` growth check skipped for RegExp searches (low)

The pre-check in the `replace`/`replaceAll` call handling only runs when the
search argument is a string. With a global/sticky `RegExp` reachable from the
view model (`$vm().re`), `$'` and `` $` `` still expand per match and only the
post-allocation result-size check catches it (verified: 20 000-character input
produced a ~200 000 000-character string before throwing).

- Detect a `RegExp` search safely through the built-in `global` getter (it
  requires the RegExp internal slots, so a shadowed property cannot lie).
- For a global regex bound the match count by `sourceLength + 1`; for a
  single-shot (non-global) regex use `1`.
- Reject when `sourceLength + matchCount * sourceLength > MAX_STRING_LENGTH`.
  Non-`$'`/`` $` `` replacements are already at most linear and stay covered by
  the post-call limit, so common `replace(/ /g, '-')` calls are not rejected.

### 3. Rejected form wiring is permanently latched (low)

`recordRejectedWiring()` stopped the recreate thrash, but the only retriggers are
a new `formGroup`, a new evaluated name or a policy change. When the control or
nested group that blocked the bind is removed/replaced by the host, the child
stays unwired.

- Record the exact blocking control (path + `AbstractControl` identity) when the
  rejection is caused by an existing control/group.
- On every change, re-check that the recorded blocker is still the control found
  at the recorded path; if it was removed or replaced, retry the wiring.
- Keep the existing stability: an unchanged blocker still does not recreate the
  component (no thrash).

### 4. Documentation gaps (low)

- README (both copies): expression-result restrictions (nested host objects,
  accessor properties skipped, 32 levels / 100 000 properties), the
  `requireScopedRegistry` scope (registry names only) and the retry semantics of
  a rejected form bind.
- `CLAUDE.md`: update the expression and form-wiring gotchas to match.

## Tests

- `safe-expression.spec.ts`
  - accessor properties on returned/nested plain objects are accepted and never
    invoked;
  - nested host objects on data properties are still rejected next to accessors;
  - result depth (33 levels) and size (100 001 elements) limits still throw;
  - `$'`/`` $` `` on a global regex throws before returning;
  - `$'` on a non-global regex with a large source throws (2 × source bound);
  - short regex replacements with `$'`/`` $` `` and large literal regex
    replacements still evaluate (no false positives).
- `fg-dynamic.component.spec.ts`
  - a rejected flat bind is retried once the conflicting control is removed;
  - a rejected dotted bind is retried once the conflicting nested control is
    removed;
  - the existing no-recreate-with-unchanged-blocker test stays green.
- Keep the whole existing suite green.

## Verification

- `npm run test -- --no-watch`
- `npm run build`
- `README.md` and `projects/fg-dynamic-component/README.md` remain byte-identical.
