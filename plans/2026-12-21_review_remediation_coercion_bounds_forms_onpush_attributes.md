# Review Remediation — Coercion Hooks, Replacement Bounds, Form Wiring and Attributes

**Date:** 2026-12-21
**Scope:** Full-repository review at `HEAD dc100f9` (`5.0.3`).
**Goal:** Implement every confirmed finding from the review, add regression
coverage, and keep the existing suite and package build green.

## Findings and fixes

### 1. Array coercion hooks bypass the expression method policy (medium/high)
`assertSafeCoercionValue()` returned immediately for arrays after checking their
elements. Hooks defined on the array itself (`toString`, `valueOf`,
`Symbol.toPrimitive`, `Symbol.isConcatSpreadable`) were never inspected, so an
allowed native method such as `join`, `concat`, `padStart` or `replace` could
invoke a custom host hook through an array value. Receiver hooks such as a
`concat` receiver's `Symbol.isConcatSpreadable` were also unchecked.

- Check coercion hooks on the value itself and still recurse into array
  elements.
- Check the receiver hooks for `Array.prototype.concat` and the `join`
  indirection used by `Array.prototype.toString`.
- Add regression tests for custom array `toString`, `Symbol.toPrimitive` and
  `Symbol.isConcatSpreadable` hooks used through `join`, `concat` and callback
  replacement results.

### 2. Callback replacements bypass the `replace`/`replaceAll` size bound (medium)
The growth pre-check only ran for string replacements. A callback replacement
could return a large string for every match and allocate a huge result before
the post-call length check ran.

- Wrap callback replacements with an accumulated-production bound based on the
  source length (`sourceLength + produced <= MAX_STRING_LENGTH`) so the native
  method aborts before building an oversized result.
- Keep validating callback return values for host objects and unsafe coercion
  hooks.
- Add tests for growing and non-growing callback replacements, including a
  string replacement result exceeding the limit.

### 3. Dotted bracket form-control names break `FormGroup.get()` (medium)
`parsePath` supports bracket segments containing dots (`a['b.c']`), but form
wiring used string lookups (`parent.get(key)`). `AbstractControl.get(string)`
splits on dots, so literal keys containing dots were not found: pre-existing
controls were not detected/reused, and owned controls/groups were leaked on
cleanup.

- Add a literal control lookup helper using `Object.hasOwn(group.controls, key)`
  and use it in `getExistingControl`, `wireFormControl`,
  `ensureFormGroupPath`, `pruneCreatedFormGroups` and `cleanup`.
- Add tests for creating, syncing, reusing and removing dotted bracket names.

### 4. Form-wiring retry does not run for OnPush hosts (medium/low)
The blocker retry relied on `ngDoCheck`, but `FGDynamicComponent` is OnPush.
When a host component is also OnPush and only mutates the `FormGroup`,
Angular skips checking the dynamic component and `ngDoCheck` never runs.

- While a wiring blocker is recorded, subscribe to the `FormGroup` change
  stream (`valueChanges`, which emits on `addControl`/`removeControl`/
  `setControl`) and call `ChangeDetectorRef.markForCheck()` so the component is
  checked and can retry.
- Unsubscribe when the blocker clears, wiring succeeds, or the component is
  cleaned up.
- Add a regression test with an OnPush host component that removes the
  blocking control without changing any input reference.

### 5. Rejected attribute values leave stale DOM attributes (low)
When a previously applied attribute changed to an unsafe URL, a non-primitive
value or an oversized value, `setAttributes()` skipped the update without
removing the old attribute.

- Remove and bookkeeping-clear a previously applied attribute whenever the new
  value is rejected/ignored.
- Add tests for `href` changing to an unsafe URL and `title` changing to a
  non-primitive/oversized value.

## Tests

- `safe-expression.spec.ts`
  - array values with custom `toString`, `Symbol.toPrimitive` and
    `Symbol.isConcatSpreadable` hooks are rejected without invoking the hooks;
  - callback `replace`/`replaceAll` growth is rejected before the result is built,
    including a callback returning a string over the limit;
  - existing replacement/coercion tests stay green.
- `fg-dynamic.component.spec.ts`
  - dotted bracket control names create, sync, reuse and clean up correctly;
  - OnPush host retries rejected wiring after blocker removal;
  - rejected attribute updates remove stale DOM attributes (`href` becoming
    unsafe, `title` becoming a non-primitive value and `data-long` exceeding
    the value-length limit).

## Verification

- `npm run test -- --no-watch`
- `npm run build`
- `README.md` and `projects/fg-dynamic-component/README.md` remain byte-identical.
