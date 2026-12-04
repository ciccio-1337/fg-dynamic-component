# Review Remediation — URL, Forms and Expressions

**Date:** 2026-12-03
**Scope:** Full-repository review at `HEAD 6a6711c` (working tree was clean).
**Goal:** Fix every confirmed finding from the review, close the lower-severity
hardening gaps, and add regression coverage.

## High

1. **Backslash URL origin bypass** (`fg-dynamic.component.ts`)
   `isSafeUrl()` treats `\\evil.example/x`, `\/evil.example/x` and
   `/\evil.example/x` as relative because it only checks for a leading `//`.
   Browsers resolve them as protocol-relative URLs, so `href`/`src` can load a
   cross-origin resource even when `allowExternalUrls` is false.
   Normalize/reject backslashes before the authority and scheme checks.

2. **`replace`/`replaceAll` callback coercion bypass** (`safe-expression.ts`)
   The replacement callback's return value is coerced by the native method
   without the coercion-hook check, so `$vm().text.replace("x", () => $vm().obj)`
   runs a custom `toString`/`valueOf`/`Symbol.toPrimitive`.
   Wrap callback replacements and validate their return value with
   `assertSafeValueDeep` and `assertSafeCoercionValue`.

## Medium

3. **Stored `null`/`undefined` treated as a missing form path**
   (`fg-dynamic.component.ts`)
   `getModelPropertyValue()` returns the default value for a stored `null` or
   `undefined`, so `syncFormControlFromViewModel()` skips it and the control
   keeps a stale value after an external reset.
   Distinguish "path missing" from "stored nullish" and write the nullish value
   back to the control.

4. **Rejected form wiring recreates the component on every change**
   (`fg-dynamic.component.ts`)
   Failed wiring leaves `_wiredFormGroup`/`_wiredControlName` unset, so
   `rewireFormIfNeeded()` always sees a change and destroys/recreates the
   component. Record the attempted wiring even when it fails; retry only when
   the group, evaluated name or `allowExistingControls` policy changes.

5. **Unresolved `$event`/`$ev` expression wired as a control name**
   (`fg-dynamic.component.ts`)
   `resolveFormControlName()` does not use `isUnresolvedExpression()`, so
   `attributes: { name: '$event.field' }` creates a literal `$event` group.
   Ignore unresolved control names.

## Low / hardening

6. **Host objects nested in arrays/objects** (`safe-expression.ts`)
   `assertSafeValue()` only checks the top level, so `$vm().list.slice()` or
   `{ ...$vm().obj }` can carry a DOM node into a component input.
   Add a bounded deep check for the final expression result (arrays and plain
   objects, own data descriptors only).

7. **`replaceAll` special replacement patterns allocate O(n²)**
   (`safe-expression.ts`)
   The pre-check only compares replacement/search lengths, so `$'` and `` $` ``
   can expand each match with the remaining suffix before the post-call limit
   throws. Treat them as potentially source-length growth in the pre-check.

8. **`requireScopedRegistry` rejects direct component classes**
   (`fg-dynamic.component.ts`)
   The global-registry check runs before looking at the type. A direct Angular
   component class does not use the registry, so apply the check only to string
   registry names, matching the README wording.

9. **Stale attributes/disabled state when a value becomes unresolved**
   (`fg-dynamic.component.ts`)
   `setAttributes()` skips an unresolved expression without removing a
   previously applied value; `setFormControlStatus()` leaves a previously
   managed disabled state. Remove the attribute and restore the previous
   disabled state.

## Tests

- Component spec: backslash URL variants; stored null/undefined sync and missing
  path; rejected-wiring stability and policy-change retry; unresolved control
  name; stale attribute removal and disabled-state restoration; direct type with
  `requireScopedRegistry`.
- Safe-expression spec: nested host objects in returned arrays/objects, array
  extra properties and spread; callback return coercion and host-object
  rejection for `replace`/`replaceAll`; `$'`/`` $` `` growth pre-check.
- Keep the existing suite green.

## Verification

- `npm run test -- --no-watch`
- `npm run build`
- `README.md` and `projects/fg-dynamic-component/README.md` remain byte-identical.
