# Review Remediation — Expression Protocol Hooks, Array Accessors/Bounds, Form Equality and Boolean Attributes

**Date:** 2026-12-23
**Scope:** Full-repository review at `HEAD d947b4c` (`5.0.4`).
**Goal:** Implement every confirmed finding from the review, add regression
coverage, and keep the existing suite and package build green.

## Findings and fixes

### 1. Native string methods invoke unvalidated protocol hooks and `RegExp.exec` (high)
`assertSafeCoercionHooks()` checked coercion hooks (`toString`, `valueOf`,
`toLocaleString`, `Symbol.toPrimitive`, `Symbol.isConcatSpreadable`) but not the
protocol hooks consulted by allowlisted string methods:

- `replace`/`replaceAll` read `Symbol.replace` on the search argument;
- `split` reads `Symbol.split` on the separator;
- `includes`/`startsWith`/`endsWith` read `Symbol.match` on the search;
- native `RegExp` protocol methods read the search's overridable `exec`.

- Validate `Symbol.replace`/`Symbol.split`/`Symbol.match` descriptors (own and
  inherited) before the call; reject accessors and non-native hooks without
  invoking them.
- Require `RegExp` objects passed to these methods to be genuine native
  `RegExp` instances with safe (`RegExp.prototype`) `exec`/protocol methods and
  no own accessors or unsafe override properties.
- Add regression tests for custom/accessor `Symbol.replace`, `Symbol.split`,
  `Symbol.match` and custom `RegExp.exec` (including `replaceAll`/`split`),
  asserting the hooks are never invoked and normal regex calls still work.

### 2. Allowlisted array methods invoke element accessors (high)
`readMember()` and `forEachArrayElement()` reject accessors, but native array
methods (`map`, `filter`, `slice`, `concat`, `includes`, `reduce`, `flatMap`, …)
read `length` and index properties with `Get`, which invokes accessors on the
receiver array, inherited prototype indices, or arrays flattened/spread by the
method.

- Validate array-like receivers (data `length` within `MAX_SAFE_VALUE_NODES`
  and no accessors for indices `0..length-1` along the prototype chain) before
  any allowlisted `Array.prototype` method runs.
- Validate spreadable `concat` receivers/arguments and nested arrays traversed
  by `flat`/`flatMap`, leaving holes untouched and rejecting cycles.
- Add regression tests for element accessors on receiver arrays and nested
  arrays passed through `concat`/`flat`/`flatMap`, asserting getters never run.

### 3. Intermediate array results are unbounded, enabling memory exhaustion (medium/high)
Result validation (`assertSafeValueDeep`) ran only on the final expression
result. Native methods could amplify arrays inside callbacks or chains before
that check:

- `reduce((a) => a.concat(a), [1])` doubles an array on every iteration;
- `flatMap(() => $vm().big)` multiplies receiver and callback-result lengths;
- array literal spreads can grow an intermediate array past the node cap.

- Precompute and bound `concat` result length before allocating.
- Precompute and bound `flat` flattened output length; wrap `flatMap` callbacks
  to validate returned arrays and track accumulated output length before the
  native method appends it.
- Cap array literal/spread-built arrays and call arguments at
  `MAX_SAFE_VALUE_NODES`, and reject native array results exceeding the cap.
- Add tests for doubling `concat`, `flatMap` amplification, and spread array
  amplification; verify normal bounded calls keep working.

### 4. `allowViewModelMutation` also grants custom `set`/`update` view-model methods (medium/low)
When `allowViewModelMutation` was enabled, the component appended plain string
entries `'set'`/`'update'` to `allowedMethods`. String entries are root-scoped
and apply to `$vm()` values too, so `$vm().set(...)` could call a custom
view-model method named `set` even when `allowCustomMethods` was false.

- Grant the wrapper functions by identity using
  `{ name: 'set', on: $vm }` / `{ name: 'update', on: $vm }`.
- Add a component regression test that custom view-model `set`/`update` methods
  are rejected under `allowViewModelMutation`, while `$vm.set`/`$vm.update`
  still work.

### 5. `valuesEqual()` misses real changes for `Date`/class instances and sparse arrays (medium/low)
`valuesEqual()` compared only own enumerable keys of objects with matching
prototypes. Distinct `Date`, `Map`, `Set` or class instances with the same (or
no) enumerable keys appeared equal, and array `length` was ignored, so external
view-model changes could skip `FormControl` synchronization.

- Compare array `length` explicitly.
- Treat distinct objects whose prototype is neither `Object.prototype` nor
  `null` as unequal (`Object.is` handles the same-reference case first).
- Add tests synchronizing a changed `Date` and a sparse array length change into
  a `FormControl`.

### 6. Boolean attributes accept non-primitive values as truthy (low)
Boolean attributes were passed to `toBoolean()` before the primitive-value
check, so `{ hidden: {} }` or `{ disabled: [] }` applied the attribute despite
the documented primitive-only rule.

- Reject non-null/non-primitive values (`object`, `function`, `symbol`) for
  boolean attributes as well, remove any previously applied attribute, and log
  the existing non-primitive warning.
- Add a regression test that non-primitive `hidden`/`disabled` values are not
  applied and clear a previously applied boolean attribute.

## Verification

- `npm run test -- --no-watch`
- `npm run build`
- `README.md` and `projects/fg-dynamic-component/README.md` remain byte-identical.
