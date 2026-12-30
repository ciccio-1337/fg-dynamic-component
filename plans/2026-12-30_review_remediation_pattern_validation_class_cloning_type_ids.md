# Review Remediation — Pattern Validation, Class Cloning, Type Identity Retention and `Symbol.toStringTag` Accessors

**Date:** 2026-12-30
**Scope:** Uncommitted refactor changes on top of `HEAD 75982e5` (`5.0.5`).
**Goal:** Fix every confirmed finding from the review, add regression coverage,
and keep the existing suite and package build green.

## Findings and fixes

### 1. Pattern validators are silently disabled for complex patterns (medium)
`maxPatternInputLength()` returns `0` for patterns with five or more unbounded
quantifiers, or a narrow-quantifier choice product above 1024. The caller in
`FGValidatorBinder.createPatternValidator()` treated `0` as "ignore the
validator", so such patterns stopped enforcing anything (for example
`^[a-z]+-[a-z]+-[a-z]+-[a-z]+-[a-z]+$`). Previously these patterns were enforced
with the 1024-character input cap.

- Keep the pattern validator installed when `maxPatternInputLength()` returns
  `0`; use the bound as-is so only empty input is tested, and log a dev warning
  that says the input was limited rather than that validation was ignored.
- Document the `0` return contract in `pattern-safety.ts`.
- Add unit assertions for `maxPatternInputLength()` and component regression
  tests that patterns with too many wide or narrow quantifiers still report
  `pattern` errors for non-matching/non-empty values.

### 2. Class clones preserve read-only descriptors and swallowed failures desync form state (low/medium)
With `allowClassInstances: true`, `cloneContainerShallow()` copied original
property descriptors verbatim. Frozen class instances or non-configurable
properties caused `setModelPropertyValue()`'s `defineOwn()` to throw; the error
was swallowed, but the form subscription still advanced
`_lastSyncedControlValue` and emitted the unmodified clone. A later sync could
then revert the control.

- Clone class instance own data properties as writable/configurable own
  properties (preserving enumerable and prototype, copying accessors without
  invoking them).
- Make `setModelPropertyValue()` return a boolean indicating whether the write
  was applied; return `false` for missing paths, blocked accessors, class-member
  shadows, non-mutable containers and caught errors.
- In `FGFormBinder.bindFormControlValueChanges()`, skip bookkeeping and the
  `viewModel.set()` call when the write was not applied, logging a dev warning.
- Add tests for writing into a frozen class instance, reporting write success,
  and ensuring blocked writes (class accessors) do not emit a cloned model.

### 3. `_typeIds` retains function/object types forever (low)
`_typeIds` used a strong `Map`, retaining every distinct loader function or
promise type for the lifetime of the component while computing the projected
items signature.

- Switch `_typeIds` to a `WeakMap<object, number>` with a monotonic id counter,
  handling nullish/primitive types via `String(type)`.
- Add a regression test that `_typeIds` is a `WeakMap`, distinct loader
  functions with identical source get distinct ids, and `null` types are handled.

### 4. `allowClassInstances` can invoke `Symbol.toStringTag` accessors (low)
`isMutableContainer()` used `Object.prototype.toString.call(value)`, which
reads `Symbol.toStringTag` and therefore runs a user-defined getter or proxy
trap on class instances, contradicting the accessor-skipping guarantees.

- Replace the direct `toString` check with a descriptor walk over the prototype
  chain: reject accessor `Symbol.toStringTag` definitions without invoking them,
  reject non-`'Object'` data tags, and only fall back to
  `Object.prototype.toString.call(value)` when no `Symbol.toStringTag` property
  exists anywhere on the chain.
- Add a regression test with a class defining a `Symbol.toStringTag` getter,
  asserting the getter never runs and the model is left untouched.

## Verification

- `npm run test -- --no-watch`
- `npm run build`
- `README.md` and `projects/fg-dynamic-component/README.md` remain byte-identical.
