/**
 * Small, allowlisted expression interpreter used for the `$vm` / `$event` binding
 * feature of `FGDynamicComponent`.
 *
 * This intentionally does NOT use `eval`, `new Function`, or any other
 * string-to-code primitive. Only the following constructs are supported:
 *
 * - literals (string, number, boolean, null, undefined, NaN, Infinity)
 * - identifiers from the provided variables (`$vm`, `$event`, arrow parameters)
 * - member access: `a.b`, `a['b']`, optional chaining `a?.b`
 * - calls: `$vm()`, `$vm.update(fn)`, `$event.value`
 * - unary: `!`, `-`, `+`, `typeof`
 * - binary/logical/ternary operators
 * - array and object literals, including spread
 * - expression-bodied arrow functions (and arrow blocks containing `return`)
 *
 * Assignments, `new`, `this`, globals (e.g. `window`, `fetch`), template
 * literals and regular-expression literals are rejected. Prototype-related
 * property names are blocked at every access.
 *
 * Expressions are also treated as a capability boundary: browser host objects
 * (DOM nodes, events, `window`, `document`, storage, …) are never readable and
 * methods can only be invoked through an allowlist. This prevents an expression
 * from escaping through `$event`/`$vm` values that happen to reference the DOM.
 */

const MAX_SOURCE_LENGTH = 2000;
const MAX_TOKENS = 4000;
const MAX_PARSE_DEPTH = 80;
const MAX_EVALUATION_STEPS = 20000;
const MAX_EVALUATION_DEPTH = 80;
const MAX_STRING_LENGTH = 100000;
const MAX_REPEAT_COUNT = 10000;
const MAX_SAFE_VALUE_DEPTH = 32;
const MAX_SAFE_VALUE_NODES = 100000;

/**
 * A single method capability granted to expressions.
 *
 * `receiver` defaults to `'root'`, which only permits the call on the `$vm`
 * capability or on the value returned by `$vm()`. Granting a method name to
 * every reachable object (`'any'`) is only safe for fully trusted view models;
 * `on` pins the capability to one object identity.
 */
export interface FGDynamicAllowedMethod {
    name: string;
    receiver?: 'root' | 'any';
    on?: object;
}

/**
 * Public policy for expression evaluation.
 *
 * By default expressions are read-only and can only call native built-ins
 * (`Array.prototype.map`, `String.prototype.slice`, …) plus the callable `$vm`
 * wrapper. Custom view-model methods and `$vm.set`/`$vm.update` must be enabled
 * explicitly by the host application.
 */
export interface FGDynamicExpressionOptions {
    /** Allow calling any method found on a view-model value. Defaults to `false`. */
    allowCustomMethods?: boolean;
    /**
     * Methods that may be called even when `allowCustomMethods` is false.
     * String entries are root-scoped: they apply to `$vm` and the value returned
     * by `$vm()`, not to arbitrary nested objects.
     */
    allowedMethods?: readonly (string | FGDynamicAllowedMethod)[];
}

/**
 * Identifiers bound by the host that an arrow parameter must never shadow.
 * Shadowing `$vm` used to turn a parameter into a trusted direct-call target.
 */
const RESERVED_BINDING_NAMES: ReadonlySet<string> = new Set(['$vm', '$event', '$ev']);

/** Property names that may never be read, written or used as bindings. */
const FORBIDDEN_PROPERTIES: ReadonlySet<string> = new Set([
    '__proto__',
    'prototype',
    'constructor',
    'caller',
    'callee',
    'arguments',
    '__defineGetter__',
    '__defineSetter__',
    '__lookupGetter__',
    '__lookupSetter__',
    // Function capabilities that can defeat the method policy.
    'call',
    'apply',
    'bind',
    // Browser globals and DOM escape hatches.
    'window',
    'self',
    'globalThis',
    'global',
    'top',
    'parent',
    'frames',
    'opener',
    'document',
    'ownerDocument',
    'defaultView',
    'contentWindow',
    'contentDocument',
    'location',
    'cookie',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'navigator',
    'history',
    'screen',
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'Worker',
    'importScripts',
    'postMessage',
    'sendBeacon',
    'setTimeout',
    'setInterval',
    'setImmediate',
    'requestAnimationFrame',
    'open',
    'close',
    'write',
    'writeln',
    'innerHTML',
    'outerHTML',
    'insertAdjacentHTML',
    'eval',
    'Function'
]);

/**
 * Built-in methods that are safe to invoke from an expression. Identity checks
 * are used instead of name checks, so an attacker cannot shadow `map` with a
 * custom function and have it accepted.
 */
const SAFE_NATIVE_METHODS: ReadonlySet<Function> = new Set<Function>([
    Array.prototype.at,
    Array.prototype.concat,
    Array.prototype.entries,
    Array.prototype.every,
    Array.prototype.filter,
    Array.prototype.find,
    Array.prototype.findIndex,
    Array.prototype.flat,
    Array.prototype.flatMap,
    Array.prototype.forEach,
    Array.prototype.includes,
    Array.prototype.indexOf,
    Array.prototype.join,
    Array.prototype.keys,
    Array.prototype.lastIndexOf,
    Array.prototype.map,
    Array.prototype.reduce,
    Array.prototype.reduceRight,
    Array.prototype.slice,
    Array.prototype.some,
    Array.prototype.toLocaleString,
    Array.prototype.toString,
    Array.prototype.values,
    String.prototype.at,
    String.prototype.charAt,
    String.prototype.charCodeAt,
    String.prototype.codePointAt,
    String.prototype.concat,
    String.prototype.endsWith,
    String.prototype.includes,
    String.prototype.indexOf,
    String.prototype.lastIndexOf,
    String.prototype.localeCompare,
    String.prototype.normalize,
    String.prototype.padEnd,
    String.prototype.padStart,
    String.prototype.repeat,
    String.prototype.replace,
    String.prototype.replaceAll,
    String.prototype.slice,
    String.prototype.split,
    String.prototype.startsWith,
    String.prototype.substring,
    String.prototype.substr,
    String.prototype.toLocaleLowerCase,
    String.prototype.toLocaleUpperCase,
    String.prototype.toLowerCase,
    String.prototype.toString,
    String.prototype.toUpperCase,
    String.prototype.trim,
    String.prototype.trimEnd,
    String.prototype.trimStart,
    String.prototype.valueOf,
    Number.prototype.toExponential,
    Number.prototype.toFixed,
    Number.prototype.toLocaleString,
    Number.prototype.toPrecision,
    Number.prototype.toString,
    Number.prototype.valueOf,
    Boolean.prototype.toString,
    Boolean.prototype.valueOf,
    BigInt.prototype.toString,
    BigInt.prototype.valueOf,
    Date.prototype.getDate,
    Date.prototype.getDay,
    Date.prototype.getFullYear,
    Date.prototype.getHours,
    Date.prototype.getMilliseconds,
    Date.prototype.getMinutes,
    Date.prototype.getMonth,
    Date.prototype.getSeconds,
    Date.prototype.getTime,
    Date.prototype.getUTCDate,
    Date.prototype.getUTCFullYear,
    Date.prototype.toISOString,
    Date.prototype.toJSON,
    Date.prototype.toLocaleDateString,
    Date.prototype.toLocaleString,
    Date.prototype.toLocaleTimeString,
    Date.prototype.toString,
    Date.prototype.valueOf,
    Object.prototype.hasOwnProperty,
    Object.prototype.isPrototypeOf,
    Object.prototype.propertyIsEnumerable,
    Object.prototype.toLocaleString,
    Object.prototype.toString,
    Object.prototype.valueOf
]);

/**
 * Native protocol hooks that may run while `join`/`concat`/`String()` coerce a
 * value. Custom implementations are rejected; built-ins such as
 * `Date.prototype.toString` are harmless.
 */
const SAFE_COERCION_HOOKS: ReadonlySet<Function> = new Set<Function>([
    Object.prototype.toString,
    Object.prototype.valueOf,
    Object.prototype.toLocaleString,
    Array.prototype.toString,
    Array.prototype.toLocaleString,
    Date.prototype.toString,
    Date.prototype.valueOf,
    Date.prototype.toLocaleString,
    Date.prototype.toLocaleDateString,
    Date.prototype.toLocaleTimeString,
    Date.prototype[Symbol.toPrimitive],
    Number.prototype.toString,
    Number.prototype.valueOf,
    Number.prototype.toLocaleString,
    String.prototype.toString,
    String.prototype.valueOf,
    Boolean.prototype.toString,
    Boolean.prototype.valueOf,
    BigInt.prototype.toString,
    BigInt.prototype.valueOf,
    RegExp.prototype.toString,
    Error.prototype.toString
]);

const INTERPRETER_FUNCTIONS = new WeakSet<Function>();

/**
 * Sentinel returned when an optional link short-circuits. It propagates through
 * the remaining links of the same postfix chain and becomes `undefined` at an
 * expression boundary, matching JavaScript `?.` semantics.
 */
const OPTIONAL_SHORT_CIRCUIT = Symbol('optional-short-circuit');

function normalizeOptional(value: unknown): unknown {
    return value === OPTIONAL_SHORT_CIRCUIT ? undefined : value;
}

/** Native methods that invoke a user-supplied callback. */
const CALLBACK_NATIVE_METHODS: ReadonlySet<Function> = new Set<Function>([
    Array.prototype.every,
    Array.prototype.filter,
    Array.prototype.find,
    Array.prototype.findIndex,
    Array.prototype.flatMap,
    Array.prototype.forEach,
    Array.prototype.map,
    Array.prototype.reduce,
    Array.prototype.reduceRight,
    Array.prototype.some,
    String.prototype.replace,
    String.prototype.replaceAll
]);

/** Native array methods that read the receiver's `length` and indexed elements. */
const ARRAY_NATIVE_METHODS: ReadonlySet<Function> = new Set<Function>([
    Array.prototype.at,
    Array.prototype.concat,
    Array.prototype.entries,
    Array.prototype.every,
    Array.prototype.filter,
    Array.prototype.find,
    Array.prototype.findIndex,
    Array.prototype.flat,
    Array.prototype.flatMap,
    Array.prototype.forEach,
    Array.prototype.includes,
    Array.prototype.indexOf,
    Array.prototype.join,
    Array.prototype.keys,
    Array.prototype.lastIndexOf,
    Array.prototype.map,
    Array.prototype.reduce,
    Array.prototype.reduceRight,
    Array.prototype.slice,
    Array.prototype.some,
    Array.prototype.toLocaleString,
    Array.prototype.toString,
    Array.prototype.values
]);

const REGEXP_PROTOCOL_REPLACE: Function = RegExp.prototype[Symbol.replace];
const REGEXP_PROTOCOL_SPLIT: Function = RegExp.prototype[Symbol.split];
const REGEXP_PROTOCOL_MATCH: Function = RegExp.prototype[Symbol.match];
const REGEXP_EXEC: Function = RegExp.prototype.exec;

/** Detects a genuine `RegExp` by its internal slot, without reading properties. */
function isNativeRegExp(value: unknown): boolean {
    if (value == null || typeof value !== 'object') {
        return false;
    }

    try {
        const sourceGetter = Object.getOwnPropertyDescriptor(RegExp.prototype, 'source')?.get;
        if (!sourceGetter) {
            return false;
        }
        sourceGetter.call(value);
        return true;
    } catch {
        return false;
    }
}

/**
 * Rejects RegExp objects whose protocol methods, `exec` or own properties were
 * overridden, so native string methods cannot invoke host code through them.
 */
function assertSafeRegExpObject(value: unknown): void {
    if (!isNativeRegExp(value) || Object.getPrototypeOf(value as object) !== RegExp.prototype) {
        fail('Unsupported regular expression value.');
    }

    for (const key of Reflect.ownKeys(value as object)) {
        const descriptor = Object.getOwnPropertyDescriptor(value as object, key);
        if (!descriptor) {
            continue;
        }
        if (!('value' in descriptor)) {
            fail('Access to accessor properties is not allowed.');
        }

        const propertyValue = descriptor.value;
        if (key === 'lastIndex' && typeof propertyValue === 'number') {
            continue;
        }
        if (key === 'exec' && propertyValue === REGEXP_EXEC) {
            continue;
        }
        if (key === Symbol.replace && propertyValue === REGEXP_PROTOCOL_REPLACE) {
            continue;
        }
        if (key === Symbol.split && propertyValue === REGEXP_PROTOCOL_SPLIT) {
            continue;
        }
        if (key === Symbol.match && propertyValue === REGEXP_PROTOCOL_MATCH) {
            continue;
        }
        if (typeof propertyValue === 'object' || typeof propertyValue === 'function') {
            fail('Unsafe regular expression property.');
        }
    }
}

/**
 * Validates a protocol lookup (`Symbol.replace`/`Symbol.split`) without
 * invoking getters. Only the matching native `RegExp` protocol method is
 * accepted; custom hooks require explicit method access elsewhere.
 */
function assertSafeSymbolHookArgument(value: unknown, hookSymbol: symbol, nativeHook: Function): void {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
        return;
    }

    const descriptor = findPropertyDescriptor(value as object, hookSymbol);
    if (!descriptor) {
        return;
    }
    if (!('value' in descriptor)) {
        fail('Access to accessor properties is not allowed.');
    }

    const hook = descriptor.value;
    if (hook == null) {
        return;
    }
    if (typeof hook !== 'function' || hook !== nativeHook) {
        fail('Calling custom methods is not allowed.');
    }
    assertSafeRegExpObject(value);
}

/** Rejects accessor `Symbol.match` hooks read by `includes`/`startsWith`/`endsWith`. */
function assertSafeMatchLookup(value: unknown): void {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
        return;
    }

    const descriptor = findPropertyDescriptor(value as object, Symbol.match);
    if (!descriptor) {
        return;
    }
    if (!('value' in descriptor)) {
        fail('Access to accessor properties is not allowed.');
    }
    if (descriptor.value) {
        fail('Calling custom methods is not allowed.');
    }
}

/**
 * Validates an array-like receiver before a native array method reads its
 * `length` and indexed elements. Accessors are rejected without invoking them,
 * and oversized lengths are rejected before allocation.
 */
function assertSafeArrayLike(value: unknown): number {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
        if (typeof value === 'string') {
            if (value.length > MAX_SAFE_VALUE_NODES) {
                fail('Value is too large.');
            }
            return value.length;
        }
        return 0;
    }

    const lengthDescriptor = findPropertyDescriptor(value as object, 'length');
    if (!lengthDescriptor) {
        return 0;
    }
    if (!('value' in lengthDescriptor)) {
        fail('Access to accessor properties is not allowed.');
    }

    const rawLength = lengthDescriptor.value;
    if (typeof rawLength !== 'number' || !Number.isFinite(rawLength) || rawLength < 0
        || rawLength > MAX_SAFE_VALUE_NODES || Math.floor(rawLength) !== rawLength) {
        fail('Invalid or oversized array length.');
    }

    for (let index = 0; index < rawLength; index++) {
        const descriptor = findPropertyDescriptor(value as object, index);
        if (descriptor && !('value' in descriptor)) {
            fail('Access to accessor properties is not allowed.');
        }
    }

    return rawLength;
}

function isConcatSpreadableValue(value: unknown): boolean {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
        return false;
    }

    const descriptor = findPropertyDescriptor(value as object, Symbol.isConcatSpreadable);
    if (descriptor) {
        if (!('value' in descriptor)) {
            fail('Access to accessor properties is not allowed.');
        }
        return Boolean(descriptor.value);
    }
    return Array.isArray(value);
}

function assertSafeConcatLength(thisArg: unknown, args: readonly unknown[]): void {
    let total = 0;
    const add = (length: number): void => {
        total += length;
        if (total > MAX_SAFE_VALUE_NODES) {
            fail('Value is too large.');
        }
    };

    if (isConcatSpreadableValue(thisArg)) {
        add(assertSafeArrayLike(thisArg));
    } else {
        add(1);
    }

    for (const argument of args) {
        if (isConcatSpreadableValue(argument)) {
            add(assertSafeArrayLike(argument));
        } else {
            add(1);
        }
    }
}

/** Conservative conversion of `flat`/`flatMap` depth without invoking hooks. */
function flatDepthFromArgument(value: unknown): number {
    if (value === undefined) {
        return 1;
    }
    if (typeof value === 'number') {
        if (Number.isNaN(value) || value <= 0) {
            return 0;
        }
        return value === Infinity ? Infinity : Math.floor(value);
    }
    if (typeof value === 'string') {
        if (value.trim() === '') {
            return 0;
        }
        const numeric = Number(value);
        if (Number.isFinite(numeric)) {
            return numeric <= 0 ? 0 : Math.floor(numeric);
        }
    }
    return Infinity;
}

/**
 * Counts the elements produced by flattening an array-like value and validates
 * nested arrays before the native method allocates the result.
 */
function countFlattenedElements(value: unknown, depth: number, active: Set<object>): number {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
        if (typeof value === 'string' && depth > 0) {
            return value.length;
        }
        return depth > 0 ? 0 : 1;
    }

    const object = value as object;
    if (active.has(object)) {
        fail('Cyclic arrays are not allowed.');
    }
    active.add(object);

    try {
        const length = assertSafeArrayLike(object);
        if (depth <= 0) {
            return length;
        }

        let count = 0;
        for (let index = 0; index < length; index++) {
            const descriptor = findPropertyDescriptor(object, index);
            if (!descriptor) {
                continue;
            }
            const element = descriptor.value;
            if (Array.isArray(element)) {
                count += countFlattenedElements(element, depth === Infinity ? Infinity : depth - 1, active);
            } else {
                count++;
            }
            if (count > MAX_SAFE_VALUE_NODES) {
                fail('Value is too large.');
            }
        }
        return count;
    } finally {
        active.delete(object);
    }
}

/**
 * Prevents a custom function from being smuggled into a native higher-order
 * method as an argument, which would bypass the callee method policy.
 */
function assertSafeCallbackArguments(fn: Function, args: readonly unknown[], options?: FGDynamicExpressionOptions): void {
    if (!CALLBACK_NATIVE_METHODS.has(fn)) {
        return;
    }

    for (const argument of args) {
        if (typeof argument !== 'function') {
            continue;
        }
        const argumentName = argument.name;
        if (isNativeFunction(argument) || isInterpreterFunction(argument)) {
            continue;
        }
        if (isMethodNameAllowed(argumentName, options)) {
            continue;
        }
        fail('Calling custom methods is not allowed.');
    }
}

/**
 * Prevents native methods from invoking a custom coercion hook on an element,
 * a receiver or an argument, which would bypass the method policy.
 *
 * Coercion can be triggered by `toString`/`valueOf`/`toLocaleString`, by the
 * `Symbol.toPrimitive` protocol, and (for `concat`) by
 * `Symbol.isConcatSpreadable`, so all of them are inspected. Arguments are
 * validated for every native call because most built-ins coerce at least one
 * parameter (separators, replacements, padding strings, indexes, keys, …).
 */
function assertSafeCoercion(
    fn: Function,
    thisArg: unknown,
    args: readonly unknown[],
    options?: FGDynamicExpressionOptions
): void {
    for (const argument of args) {
        assertSafeCoercionValue(argument, options, false);
    }

    if (fn === String.prototype.replace || fn === String.prototype.replaceAll) {
        assertSafeSymbolHookArgument(args[0], Symbol.replace, REGEXP_PROTOCOL_REPLACE);
    }
    if (fn === String.prototype.split) {
        assertSafeSymbolHookArgument(args[0], Symbol.split, REGEXP_PROTOCOL_SPLIT);
    }
    if (fn === String.prototype.includes || fn === String.prototype.startsWith || fn === String.prototype.endsWith) {
        assertSafeMatchLookup(args[0]);
    }

    if (fn === Array.prototype.join || fn === Array.prototype.toString) {
        if (fn === Array.prototype.toString) {
            assertSafeJoinMethod(thisArg, options);
        }
        forEachArrayElement(thisArg, (value: unknown): void => assertSafeCoercionValue(value, options, false));
        return;
    }
    if (fn === Array.prototype.concat) {
        // `concat` reads the receiver's Symbol.isConcatSpreadable hook (and any
        // overridden coercion hooks) before spreading it.
        assertSafeCoercionHooks(thisArg, options, false);
        return;
    }
    if (fn === Array.prototype.toLocaleString) {
        forEachArrayElement(thisArg, (value: unknown): void => assertSafeCoercionValue(value, options, true));
        return;
    }
    if (fn === Object.prototype.toLocaleString) {
        assertSafeCoercionValue(thisArg, options, true);
    }
}

/**
 * Validates array-like receivers and arrays consumed by native array methods
 * before invocation, rejecting accessors and bounding intermediate results.
 */
function assertSafeArrayMethodCall(fn: Function, thisArg: unknown, args: readonly unknown[]): void {
    if (!ARRAY_NATIVE_METHODS.has(fn)) {
        return;
    }

    if (fn === Array.prototype.concat) {
        assertSafeConcatLength(thisArg, args);
        return;
    }

    if (fn === Array.prototype.flat) {
        const depth = flatDepthFromArgument(args[0]);
        const count = countFlattenedElements(thisArg, depth, new Set<object>());
        if (count > MAX_SAFE_VALUE_NODES) {
            fail('Value is too large.');
        }
        return;
    }

    assertSafeArrayLike(thisArg);
}

function forEachArrayElement(value: unknown, callback: (element: unknown) => void): void {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
        return;
    }

    const lengthDescriptor = findPropertyDescriptor(value as object, 'length');
    if (!lengthDescriptor) {
        return;
    }
    if (!('value' in lengthDescriptor)) {
        fail('Access to accessor properties is not allowed.');
    }

    const rawLength = lengthDescriptor.value;
    if (typeof rawLength !== 'number' || !Number.isFinite(rawLength) || rawLength < 0
        || rawLength > MAX_STRING_LENGTH || Math.floor(rawLength) !== rawLength) {
        fail('Array coercion is too large.');
    }

    // Index access avoids invoking a custom iterator on an Array subclass, and
    // inherited descriptors are checked as well so prototype getters are caught.
    for (let index = 0; index < rawLength; index++) {
        const descriptor = findPropertyDescriptor(value as object, index);
        if (!descriptor) {
            continue;
        }
        if (!('value' in descriptor)) {
            fail('Access to accessor properties is not allowed.');
        }
        callback(descriptor.value);
    }
}

function assertSafeCoercionHooks(
    value: unknown,
    options: FGDynamicExpressionOptions | undefined,
    locale: boolean
): void {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
        return;
    }

    const hooks: readonly (string | symbol)[] = locale
        ? ['toLocaleString', 'toString', 'valueOf', Symbol.toPrimitive, Symbol.isConcatSpreadable]
        : ['toString', 'valueOf', Symbol.toPrimitive, Symbol.isConcatSpreadable];

    for (const hookName of hooks) {
        const descriptor = findPropertyDescriptor(value, hookName);
        if (!descriptor) {
            continue;
        }
        if (!('value' in descriptor)) {
            fail('Access to accessor properties is not allowed.');
        }
        const hook = descriptor.value;
        if (typeof hook !== 'function'
            || isNativeFunction(hook)
            || isInterpreterFunction(hook)
            || SAFE_COERCION_HOOKS.has(hook)) {
            continue;
        }
        if (typeof hookName === 'string' && isMethodNameAllowed(hookName, options)) {
            continue;
        }
        fail('Calling custom methods is not allowed.');
    }
}

function assertSafeJoinMethod(receiver: unknown, options?: FGDynamicExpressionOptions): void {
    if (receiver == null || (typeof receiver !== 'object' && typeof receiver !== 'function')) {
        return;
    }

    const descriptor = findPropertyDescriptor(receiver as object, 'join');
    if (!descriptor) {
        return;
    }
    if (!('value' in descriptor)) {
        fail('Access to accessor properties is not allowed.');
    }

    const join = descriptor.value;
    if (typeof join === 'function'
        && !isNativeFunction(join)
        && !isInterpreterFunction(join)
        && !isMethodNameAllowed('join', options)) {
        fail('Calling custom methods is not allowed.');
    }
}

function assertSafeCoercionValue(value: unknown, options: FGDynamicExpressionOptions | undefined, locale: boolean, depth = 0): void {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
        return;
    }
    if (depth > 16) {
        fail('Coercion chain is nested too deeply.');
    }

    // Interpreter arrows and allowlisted built-ins stringify natively. A custom
    // host function must still be rejected below, so its source cannot leak.
    if (typeof value === 'function' && (isInterpreterFunction(value) || isNativeFunction(value))) {
        return;
    }

    // Check hooks defined on the value itself before recursing into arrays.
    // Arrays may carry their own `toString`/`Symbol.toPrimitive`/spread hooks.
    assertSafeCoercionHooks(value, options, locale);

    if (Array.isArray(value)) {
        forEachArrayElement(value, (element: unknown): void => assertSafeCoercionValue(element, options, locale, depth + 1));
    }
}

/** Finds an own or inherited data descriptor without reading the property. */
function findPropertyDescriptor(value: object, property: PropertyKey): PropertyDescriptor | undefined {
    let current: object | null = value;

    while (current) {
        const descriptor = Object.getOwnPropertyDescriptor(current, property);
        if (descriptor) {
            return descriptor;
        }
        current = Object.getPrototypeOf(current);
    }

    return undefined;
}

const HOST_OBJECT_TAGS: ReadonlySet<string> = new Set([
    'Window',
    'global',
    'globalThis',
    'Document',
    'HTMLDocument',
    'XMLDocument',
    'DocumentFragment',
    'DocumentType',
    'Node',
    'NodeList',
    'HTMLCollection',
    'NamedNodeMap',
    'Element',
    'Event',
    'EventTarget',
    'CustomEvent',
    'MouseEvent',
    'KeyboardEvent',
    'PointerEvent',
    'FocusEvent',
    'InputEvent',
    'Storage',
    'Location',
    'History',
    'Navigator',
    'Screen',
    'XMLHttpRequest',
    'WebSocket',
    'Worker',
    'MessagePort',
    'MessageChannel',
    'File',
    'FileList',
    'FileReader',
    'Blob',
    'FormData',
    'URL',
    'URLSearchParams',
    'MutationObserver',
    'IntersectionObserver',
    'ResizeObserver',
    'Performance'
]);

function isHostObject(value: unknown): boolean {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
        return false;
    }

    if (value === globalThis) {
        return true;
    }

    try {
        const tagDescriptor = findPropertyDescriptor(value as object, Symbol.toStringTag);

        let tag: string;

        if (tagDescriptor) {
            // Never run an accessor while classifying an untrusted value.
            if (!('value' in tagDescriptor) || typeof tagDescriptor.value !== 'string') {
                return true;
            }
            tag = tagDescriptor.value;
        } else {
            // No `Symbol.toStringTag` anywhere in the prototype chain, so this
            // call cannot invoke a getter.
            tag = Object.prototype.toString.call(value).slice(8, -1);
        }

        if (HOST_OBJECT_TAGS.has(tag)) {
            return true;
        }

        // DOM element/event subclasses use tagged names such as
        // `HTMLButtonElement` or `PointerEvent`.
        if (/(?:Element|Event|Document|Node|Observer|Collection|List|Map)$/.test(tag)
            && tag !== 'Map'
            && tag !== 'WeakMap'
            && tag !== 'Set'
            && tag !== 'WeakSet') {
            return true;
        }
    } catch {
        return true;
    }

    return false;
}

function isNativeFunction(value: unknown): value is Function {
    return typeof value === 'function' && SAFE_NATIVE_METHODS.has(value);
}

function isInterpreterFunction(value: unknown): value is Function {
    return typeof value === 'function' && INTERPRETER_FUNCTIONS.has(value);
}

/**
 * Classifies a `replace`/`replaceAll` search argument as a global regular
 * expression. The built-in `global` getter requires the RegExp internal slots,
 * so a shadowed own property or a plain object cannot claim to be a RegExp.
 * Returns `null` when `search` is not a RegExp.
 */
function isGlobalRegExpSearch(search: unknown): boolean | null {
    const globalGetter = Object.getOwnPropertyDescriptor(RegExp.prototype, 'global')?.get;

    if (!globalGetter) {
        return null;
    }

    try {
        return globalGetter.call(search) === true;
    } catch {
        return null;
    }
}

/**
 * Upper bound for the string produced by one `replace`/`replaceAll`
 * replacement. Literal characters count once; every `$` substitution token
 * (`$&`, `$'`, `` $` ``, `$n`, `$<name>`) can insert up to the whole source.
 */
function maxExpandedReplacementLength(replacement: string, sourceLength: number): number {
    let length = 0;

    for (let index = 0; index < replacement.length; index++) {
        const character = replacement[index];
        if (character !== '$') {
            length++;
            continue;
        }

        const next = replacement[index + 1];
        if (next === '$') {
            // `$$` inserts a single literal `$`.
            length++;
            index++;
            continue;
        }
        if (next === '&' || next === "'" || next === '`' || next === '<'
            || (next !== undefined && next >= '0' && next <= '9')) {
            length += sourceLength;
            index++;
            continue;
        }

        length++;
    }

    return length;
}

function assertSafeValue(value: unknown): unknown {
    if (isHostObject(value)) {
        fail('Access to host objects is not allowed.');
    }
    return value;
}

/**
 * Rejects host objects nested in arrays and plain objects. This is used for
 * the final expression result, which is the value handed to inputs/attributes,
 * so a host object cannot be smuggled past the top-level check with `slice()`,
 * `map()` or object/array spread. Only own data descriptors are inspected;
 * accessor properties are skipped without being invoked, and class instances,
 * functions and repeated references are not traversed (direct member access
 * still goes through `assertSafeValue`).
 */
function assertSafeValueDeep(value: unknown): unknown {
    const seen = new WeakSet<object>();
    let nodes = 0;

    const visit = (current: unknown, depth: number): void => {
        if (isHostObject(current)) {
            fail('Access to host objects is not allowed.');
        }
        if (current == null || typeof current !== 'object') {
            return;
        }
        if (depth > MAX_SAFE_VALUE_DEPTH) {
            fail('Value is nested too deeply.');
        }

        const object = current as object;
        if (seen.has(object)) {
            return;
        }
        seen.add(object);

        const isArray = Array.isArray(current);
        if (isArray && current.length > MAX_SAFE_VALUE_NODES) {
            fail('Value is too large.');
        }

        if (!isArray) {
            const prototype = Object.getPrototypeOf(object);
            if (prototype !== Object.prototype && prototype !== null) {
                return;
            }
        }

        // Include non-enumerable and symbol keys as well as array extras, so a
        // host object cannot be hidden on a property that spread/iteration
        // would normally skip.
        for (const key of Reflect.ownKeys(object)) {
            if (isArray && key === 'length') {
                continue;
            }
            const descriptor = Object.getOwnPropertyDescriptor(object, key);
            if (!descriptor) {
                continue;
            }
            if (!('value' in descriptor)) {
                // Accessors are never invoked by the deep walk, and member
                // access through the interpreter refuses to read them, so a
                // getter-backed value cannot reach a consumer through an
                // expression. Skip it instead of rejecting the whole result.
                continue;
            }
            nodes++;
            if (nodes > MAX_SAFE_VALUE_NODES) {
                fail('Value is too large.');
            }
            visit(descriptor.value, depth + 1);
        }
    };

    visit(value, 0);
    return value;
}

const PUNCTUATORS: readonly string[] = [
    '===', '!==', '**', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '...', '=>',
    '+', '-', '*', '/', '%', '<', '>', '!', '?', ':', '.', ',', '(', ')', '[', ']', '{', '}', ';'
];

type TokenType = 'number' | 'string' | 'identifier' | 'punctuator' | 'eof';

interface Token {
    type: TokenType;
    value: string;
    position: number;
}

interface ArgumentNode {
    spread: boolean;
    value: Node;
}

interface ObjectProperty {
    spread: boolean;
    key?: Node;
    value: Node;
    computed: boolean;
}

type Node =
    | { type: 'Literal'; value: unknown }
    | { type: 'Identifier'; name: string }
    | { type: 'Member'; object: Node; property: Node; computed: boolean; optional: boolean }
    | { type: 'Call'; callee: Node; args: ArgumentNode[]; optional: boolean }
    | { type: 'Unary'; operator: string; argument: Node }
    | { type: 'Binary'; operator: string; left: Node; right: Node }
    | { type: 'Logical'; operator: string; left: Node; right: Node }
    | { type: 'Conditional'; test: Node; consequent: Node; alternate: Node }
    | { type: 'Array'; elements: ArgumentNode[] }
    | { type: 'Object'; properties: ObjectProperty[] }
    | { type: 'Arrow'; params: string[]; body: Node; block: boolean };

interface EvaluationState {
    steps: number;
    depth: number;
    /** The genuine `$vm` capability passed by the host, if any. */
    rootVm?: unknown;
    /** Values returned by calling the root `$vm` capability during evaluation. */
    rootVmValues: WeakSet<object>;
}

export class FGDynamicExpressionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'FGDynamicExpressionError';
    }
}

function fail(message: string): never {
    throw new FGDynamicExpressionError(message);
}

function isPunctuator(token: Token, value: string): boolean {
    return token.type === 'punctuator' && token.value === value;
}

function isIdentifier(token: Token, value: string): boolean {
    return token.type === 'identifier' && token.value === value;
}

function tokenize(source: string): Token[] {
    const tokens: Token[] = [];
    let index = 0;

    while (index < source.length) {
        const character = source[index];

        if (/\s/.test(character)) {
            index++;
            continue;
        }

        if (character === '"' || character === "'") {
            const quote = character;
            let value = '';
            let cursor = index + 1;
            let closed = false;

            while (cursor < source.length) {
                const current = source[cursor];

                if (current === quote) {
                    cursor++;
                    closed = true;
                    break;
                }

                if (current === '\\') {
                    const escaped = source[cursor + 1];
                    if (escaped === undefined) {
                        fail('Unterminated string literal.');
                    }

                    switch (escaped) {
                        case 'n': value += '\n'; break;
                        case 'r': value += '\r'; break;
                        case 't': value += '\t'; break;
                        case 'b': value += '\b'; break;
                        case 'f': value += '\f'; break;
                        case 'v': value += '\v'; break;
                        case '0': value += '\0'; break;
                        case 'u': {
                            const hex = source.slice(cursor + 2, cursor + 6);
                            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
                                fail('Invalid unicode escape sequence.');
                            }
                            value += String.fromCharCode(parseInt(hex, 16));
                            cursor += 4;
                            break;
                        }
                        default: value += escaped; break;
                    }

                    cursor += 2;
                    continue;
                }

                value += current;
                cursor++;
            }

            if (!closed) {
                fail('Unterminated string literal.');
            }

            tokens.push({ type: 'string', value, position: index });
            index = cursor;
            continue;
        }

        if (/[0-9]/.test(character) || (character === '.' && /[0-9]/.test(source[index + 1] ?? ''))) {
            const match = /^(?:0[xX][0-9a-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/.exec(source.slice(index));
            if (!match) {
                fail('Invalid number literal.');
            }
            const raw = match[0];
            const numeric = Number(raw);
            if (!Number.isFinite(numeric)) {
                fail('Number literal is not finite.');
            }
            tokens.push({ type: 'number', value: raw, position: index });
            index += raw.length;
            continue;
        }

        if (/[A-Za-z_$]/.test(character)) {
            const match = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(source.slice(index));
            if (!match) {
                fail('Invalid identifier.');
            }
            tokens.push({ type: 'identifier', value: match[0], position: index });
            index += match[0].length;
            continue;
        }

        const punctuator = PUNCTUATORS.find((candidate: string): boolean => source.startsWith(candidate, index));
        if (!punctuator) {
            fail('Unexpected character in expression.');
        }

        tokens.push({ type: 'punctuator', value: punctuator, position: index });
        index += punctuator.length;
    }

    tokens.push({ type: 'eof', value: '', position: source.length });

    if (tokens.length > MAX_TOKENS) {
        fail('Expression is too complex.');
    }

    return tokens;
}

class ExpressionParser {
    private index = 0;
    private depth = 0;
    private readonly tokens: Token[];

    constructor(tokens: Token[]) {
        this.tokens = tokens;
    }

    parse(): Node {
        const expression = this.parseExpression();
        if (this.current().type !== 'eof') {
            fail('Unexpected token after expression.');
        }
        return expression;
    }

    private current(): Token {
        return this.tokens[this.index];
    }

    private peek(offset = 1): Token | undefined {
        return this.tokens[this.index + offset];
    }

    private advance(): Token {
        const token = this.tokens[this.index];
        if (token.type !== 'eof') {
            this.index++;
        }
        return token;
    }

    private matchPunctuator(value: string): boolean {
        if (isPunctuator(this.current(), value)) {
            this.advance();
            return true;
        }
        return false;
    }

    private expectPunctuator(value: string): void {
        if (!this.matchPunctuator(value)) {
            fail(`Expected "${value}".`);
        }
    }

    private enter(): void {
        this.depth++;
        if (this.depth > MAX_PARSE_DEPTH) {
            fail('Expression is nested too deeply.');
        }
    }

    private leave(): void {
        this.depth--;
    }

    private parseExpression(): Node {
        this.enter();
        try {
            return this.parseAssignment();
        } finally {
            this.leave();
        }
    }

    private parseAssignment(): Node {
        if (this.isArrowStart()) {
            return this.parseArrow();
        }
        return this.parseConditional();
    }

    private isArrowStart(): boolean {
        const token = this.current();

        if (token.type === 'identifier' && this.peek()?.value === '=>') {
            return true;
        }

        if (!isPunctuator(token, '(')) {
            return false;
        }

        let nesting = 0;
        for (let cursor = this.index; cursor < this.tokens.length; cursor++) {
            const candidate = this.tokens[cursor];
            if (candidate.type !== 'punctuator') {
                continue;
            }
            if (candidate.value === '(') {
                nesting++;
            } else if (candidate.value === ')') {
                nesting--;
                if (nesting === 0) {
                    return this.tokens[cursor + 1]?.value === '=>';
                }
            }
        }

        return false;
    }

    private parseArrow(): Node {
        const params: string[] = [];

        if (this.current().type === 'identifier') {
            const parameter = this.advance().value;
            if (FORBIDDEN_PROPERTIES.has(parameter) || RESERVED_BINDING_NAMES.has(parameter)) {
                fail('Forbidden arrow function parameter name.');
            }
            params.push(parameter);
        } else {
            this.expectPunctuator('(');
            if (!isPunctuator(this.current(), ')')) {
                do {
                    if (isPunctuator(this.current(), ')')) {
                        break;
                    }
                    const parameter = this.advance();
                    if (parameter.type !== 'identifier') {
                        fail('Arrow function parameters must be identifiers.');
                    }
                    if (FORBIDDEN_PROPERTIES.has(parameter.value) || RESERVED_BINDING_NAMES.has(parameter.value)) {
                        fail('Forbidden arrow function parameter name.');
                    }
                    params.push(parameter.value);
                } while (this.matchPunctuator(','));
            }
            this.expectPunctuator(')');
        }

        this.expectPunctuator('=>');

        if (this.matchPunctuator('{')) {
            while (this.matchPunctuator(';')) {
                // Skip empty statements.
            }

            if (!isIdentifier(this.current(), 'return')) {
                fail('Arrow function blocks must contain a return statement.');
            }

            this.advance();
            const value = this.parseExpression();
            this.matchPunctuator(';');
            this.expectPunctuator('}');
            return { type: 'Arrow', params, body: value, block: true };
        }

        return { type: 'Arrow', params, body: this.parseExpression(), block: false };
    }

    private parseConditional(): Node {
        const test = this.parseNullish();

        if (this.matchPunctuator('?')) {
            const consequent = this.parseAssignment();
            this.expectPunctuator(':');
            const alternate = this.parseAssignment();
            return { type: 'Conditional', test, consequent, alternate };
        }

        return test;
    }

    private parseNullish(): Node {
        let left = this.parseLogicalOr();
        while (this.matchPunctuator('??')) {
            const right = this.parseLogicalOr();
            left = { type: 'Logical', operator: '??', left, right };
        }
        return left;
    }

    private parseLogicalOr(): Node {
        let left = this.parseLogicalAnd();
        while (this.matchPunctuator('||')) {
            const right = this.parseLogicalAnd();
            left = { type: 'Logical', operator: '||', left, right };
        }
        return left;
    }

    private parseLogicalAnd(): Node {
        let left = this.parseEquality();
        while (this.matchPunctuator('&&')) {
            const right = this.parseEquality();
            left = { type: 'Logical', operator: '&&', left, right };
        }
        return left;
    }

    private parseEquality(): Node {
        let left = this.parseRelational();
        while (
            isPunctuator(this.current(), '===') ||
            isPunctuator(this.current(), '!==') ||
            isPunctuator(this.current(), '==') ||
            isPunctuator(this.current(), '!=')
        ) {
            const operator = this.advance().value;
            const right = this.parseRelational();
            left = { type: 'Binary', operator, left, right };
        }
        return left;
    }

    private parseRelational(): Node {
        let left = this.parseAdditive();
        while (
            isPunctuator(this.current(), '<') ||
            isPunctuator(this.current(), '>') ||
            isPunctuator(this.current(), '<=') ||
            isPunctuator(this.current(), '>=')
        ) {
            const operator = this.advance().value;
            const right = this.parseAdditive();
            left = { type: 'Binary', operator, left, right };
        }
        return left;
    }

    private parseAdditive(): Node {
        let left = this.parseMultiplicative();
        while (isPunctuator(this.current(), '+') || isPunctuator(this.current(), '-')) {
            const operator = this.advance().value;
            const right = this.parseMultiplicative();
            left = { type: 'Binary', operator, left, right };
        }
        return left;
    }

    private parseMultiplicative(): Node {
        let left = this.parseExponent();
        while (
            isPunctuator(this.current(), '*') ||
            isPunctuator(this.current(), '/') ||
            isPunctuator(this.current(), '%')
        ) {
            const operator = this.advance().value;
            const right = this.parseExponent();
            left = { type: 'Binary', operator, left, right };
        }
        return left;
    }

    private parseExponent(): Node {
        const left = this.parseUnary();
        if (this.matchPunctuator('**')) {
            this.enter();
            try {
                const right = this.parseExponent();
                return { type: 'Binary', operator: '**', left, right };
            } finally {
                this.leave();
            }
        }
        return left;
    }

    private parseUnary(): Node {
        if (
            isPunctuator(this.current(), '!') ||
            isPunctuator(this.current(), '-') ||
            isPunctuator(this.current(), '+')
        ) {
            this.enter();
            try {
                const operator = this.advance().value;
                return { type: 'Unary', operator, argument: this.parseUnary() };
            } finally {
                this.leave();
            }
        }

        if (isIdentifier(this.current(), 'typeof')) {
            this.enter();
            try {
                this.advance();
                return { type: 'Unary', operator: 'typeof', argument: this.parseUnary() };
            } finally {
                this.leave();
            }
        }

        return this.parsePostfix();
    }

    private parsePostfix(): Node {
        let node = this.parsePrimary();

        for (;;) {
            if (this.matchPunctuator('.')) {
                const property = this.advance();
                if (property.type !== 'identifier') {
                    fail('Expected a property name.');
                }
                node = {
                    type: 'Member',
                    object: node,
                    property: { type: 'Literal', value: property.value },
                    computed: false,
                    optional: false
                };
                continue;
            }

            if (this.matchPunctuator('?.')) {
                if (this.matchPunctuator('(')) {
                    node = { type: 'Call', callee: node, args: this.parseArguments(), optional: true };
                } else if (this.matchPunctuator('[')) {
                    const property = this.parseExpression();
                    this.expectPunctuator(']');
                    node = { type: 'Member', object: node, property, computed: true, optional: true };
                } else {
                    const property = this.advance();
                    if (property.type !== 'identifier') {
                        fail('Expected a property name.');
                    }
                    node = {
                        type: 'Member',
                        object: node,
                        property: { type: 'Literal', value: property.value },
                        computed: false,
                        optional: true
                    };
                }
                continue;
            }

            if (this.matchPunctuator('[')) {
                const property = this.parseExpression();
                this.expectPunctuator(']');
                node = { type: 'Member', object: node, property, computed: true, optional: false };
                continue;
            }

            if (this.matchPunctuator('(')) {
                node = { type: 'Call', callee: node, args: this.parseArguments(), optional: false };
                continue;
            }

            break;
        }

        return node;
    }

    private parseArguments(): ArgumentNode[] {
        this.enter();
        try {
            const args: ArgumentNode[] = [];

            if (!isPunctuator(this.current(), ')')) {
                do {
                    if (isPunctuator(this.current(), ')')) {
                        break;
                    }
                    const spread = this.matchPunctuator('...');
                    args.push({ spread, value: this.parseAssignment() });
                } while (this.matchPunctuator(','));
            }

            this.expectPunctuator(')');
            return args;
        } finally {
            this.leave();
        }
    }

    private parsePrimary(): Node {
        const token = this.current();

        if (token.type === 'number') {
            this.advance();
            return { type: 'Literal', value: Number(token.value) };
        }

        if (token.type === 'string') {
            this.advance();
            return { type: 'Literal', value: token.value };
        }

        if (token.type === 'identifier') {
            this.advance();
            switch (token.value) {
                case 'true': return { type: 'Literal', value: true };
                case 'false': return { type: 'Literal', value: false };
                case 'null': return { type: 'Literal', value: null };
                case 'undefined': return { type: 'Literal', value: undefined };
                case 'NaN': return { type: 'Literal', value: NaN };
                case 'Infinity': return { type: 'Literal', value: Infinity };
                default: return { type: 'Identifier', name: token.value };
            }
        }

        if (this.matchPunctuator('(')) {
            const expression = this.parseExpression();
            this.expectPunctuator(')');
            return expression;
        }

        if (this.matchPunctuator('[')) {
            return this.parseArray();
        }

        if (this.matchPunctuator('{')) {
            return this.parseObject();
        }

        return fail('Unexpected token in expression.');
    }

    private parseArray(): Node {
        this.enter();
        try {
            const elements: ArgumentNode[] = [];

            if (!isPunctuator(this.current(), ']')) {
                do {
                    if (isPunctuator(this.current(), ']')) {
                        break;
                    }
                    const spread = this.matchPunctuator('...');
                    elements.push({ spread, value: this.parseAssignment() });
                } while (this.matchPunctuator(','));
            }

            this.expectPunctuator(']');
            return { type: 'Array', elements };
        } finally {
            this.leave();
        }
    }

    private parseObject(): Node {
        this.enter();
        try {
            const properties: ObjectProperty[] = [];

            if (!isPunctuator(this.current(), '}')) {
                do {
                    if (isPunctuator(this.current(), '}')) {
                        break;
                    }

                    if (this.matchPunctuator('...')) {
                        properties.push({ spread: true, value: this.parseAssignment(), computed: false });
                        continue;
                    }

                    let key: Node;
                    let computed = false;

                    if (this.matchPunctuator('[')) {
                        key = this.parseExpression();
                        this.expectPunctuator(']');
                        computed = true;
                    } else {
                        const keyToken = this.advance();
                        if (keyToken.type === 'identifier' || keyToken.type === 'string') {
                            key = { type: 'Literal', value: keyToken.value };
                        } else if (keyToken.type === 'number') {
                            key = { type: 'Literal', value: String(Number(keyToken.value)) };
                        } else {
                            return fail('Invalid object key.');
                        }
                    }

                    this.expectPunctuator(':');
                    const value = this.parseAssignment();
                    properties.push({ spread: false, key, value, computed });
                } while (this.matchPunctuator(','));
            }

            this.expectPunctuator('}');
            return { type: 'Object', properties };
        } finally {
            this.leave();
        }
    }
}

function assertSafeProperty(property: string): void {
    if (FORBIDDEN_PROPERTIES.has(property)) {
        fail('Access to a forbidden property was blocked.');
    }
}

/** Name-only check used for coercion and callback hooks, independent of receiver. */
function isMethodNameAllowed(name: string, options?: FGDynamicExpressionOptions): boolean {
    if (options?.allowCustomMethods === true) {
        return true;
    }
    if (!Array.isArray(options?.allowedMethods)) {
        return false;
    }
    return options!.allowedMethods!.some((entry): boolean =>
        typeof entry === 'string' ? entry === name : entry?.name === name
    );
}

/** True when the receiver is the host `$vm` capability or a value it returned. */
function isRootReceiver(receiver: unknown, state: EvaluationState): boolean {
    if (receiver == null || (typeof receiver !== 'object' && typeof receiver !== 'function')) {
        return false;
    }
    if (receiver === state.rootVm) {
        return true;
    }
    return state.rootVmValues.has(receiver as object);
}

/**
 * Receiver-aware capability check. Unscoped string entries only apply to the
 * root `$vm` capability; `{ receiver: 'any' }` and `{ on }` opt into broader
 * grants explicitly.
 */
function isMethodAllowedForReceiver(
    name: string,
    receiver: unknown,
    state: EvaluationState,
    options?: FGDynamicExpressionOptions
): boolean {
    if (options?.allowCustomMethods === true) {
        return true;
    }
    if (!Array.isArray(options?.allowedMethods)) {
        return false;
    }

    for (const entry of options!.allowedMethods!) {
        if (typeof entry === 'string') {
            if (entry === name && isRootReceiver(receiver, state)) {
                return true;
            }
            continue;
        }
        if (entry == null || entry.name !== name) {
            continue;
        }
        if (entry.on !== undefined) {
            if (receiver === entry.on) {
                return true;
            }
            continue;
        }
        if ((entry.receiver ?? 'root') === 'any' || isRootReceiver(receiver, state)) {
            return true;
        }
    }

    return false;
}

function defineSafeProperty(target: Record<string, unknown>, key: string, value: unknown): void {
    assertSafeProperty(key);
    Object.defineProperty(target, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true
    });
}

function readMember(target: unknown, key: unknown, optional: boolean, state: EvaluationState, options?: FGDynamicExpressionOptions): unknown {
    if (target === OPTIONAL_SHORT_CIRCUIT) {
        return target;
    }

    if (typeof key !== 'string' && typeof key !== 'number') {
        fail('Property keys must be strings or numbers.');
    }

    const property = String(key);
    assertSafeProperty(property);

    if (target == null) {
        if (optional) {
            return OPTIONAL_SHORT_CIRCUIT;
        }
        fail('Cannot read properties of null or undefined.');
    }

    // Reject DOM/browser host objects before any property access or getter runs.
    if (isHostObject(target)) {
        fail('Access to host objects is not allowed.');
    }

    const object = Object(target) as Record<string, unknown>;
    const descriptor = Object.getOwnPropertyDescriptor(object, property);

    if (descriptor) {
        if (!('value' in descriptor)) {
            // Accessor properties can execute arbitrary code.
            fail('Access to accessor properties is not allowed.');
        }
        const value = descriptor.value;
        if (typeof value === 'function'
            && !isNativeFunction(value)
            && !isInterpreterFunction(value)
            && !isMethodAllowedForReceiver(property, target, state, options)) {
            fail('Access to custom methods is not allowed.');
        }
        return assertSafeValue(value);
    }

    // Inherited properties are only readable for explicitly safe methods, so
    // class instances cannot leak services through their prototype chain.
    let prototype = Object.getPrototypeOf(object);
    while (prototype) {
        const inheritedDescriptor = Object.getOwnPropertyDescriptor(prototype, property);
        if (inheritedDescriptor) {
            if (!('value' in inheritedDescriptor)) {
                fail('Access to inherited accessor properties is not allowed.');
            }
            const inherited = inheritedDescriptor.value;
            if (typeof inherited === 'function') {
                if (isNativeFunction(inherited) || isInterpreterFunction(inherited) || isMethodAllowedForReceiver(property, target, state, options)) {
                    return inherited;
                }
                fail('Access to custom methods is not allowed.');
            }
            fail('Access to inherited properties is not allowed.');
        }
        prototype = Object.getPrototypeOf(prototype);
    }

    return undefined;
}

function spreadValues(value: unknown): unknown[] {
    if (Array.isArray(value)) {
        // Descriptor iteration avoids invoking an overridden `slice` on an
        // Array subclass supplied by the view model.
        const values: unknown[] = [];
        forEachArrayElement(value, (element: unknown): void => {
            values.push(element);
        });
        return values;
    }
    if (typeof value === 'string') {
        if (value.length > MAX_STRING_LENGTH) {
            fail('Spread value is too large.');
        }
        return value.split('');
    }
    return fail('Spread is only supported for arrays and strings.');
}

function isPrimitive(value: unknown): boolean {
    return value == null || typeof value === 'string' || typeof value === 'number' ||
        typeof value === 'boolean' || typeof value === 'bigint';
}

function primitiveAdd(left: unknown, right: unknown): unknown {
    if (!isPrimitive(left) || !isPrimitive(right)) {
        fail('Arithmetic on objects is not allowed.');
    }
    return (left as number) + (right as number);
}

function numericOperation(operator: string, left: unknown, right: unknown): number {
    if (typeof left !== 'number' || typeof right !== 'number') {
        fail(`Operator "${operator}" only supports numbers.`);
    }

    switch (operator) {
        case '-': return left - right;
        case '*': return left * right;
        case '/': return left / right;
        case '%': return left % right;
        case '**': return left ** right;
        default: return fail(`Unsupported arithmetic operator "${operator}".`);
    }
}

function looseEquals(left: unknown, right: unknown): boolean {
    if (!isPrimitive(left) || !isPrimitive(right)) {
        fail('Loose equality is only supported for primitive values.');
    }
    return left == right;
}

function compareValues(operator: string, left: unknown, right: unknown): boolean {
    if (!isPrimitive(left) || !isPrimitive(right)) {
        fail('Comparison is only supported for primitive values.');
    }

    switch (operator) {
        case '<': return (left as number) < (right as number);
        case '>': return (left as number) > (right as number);
        case '<=': return (left as number) <= (right as number);
        case '>=': return (left as number) >= (right as number);
        default: return fail(`Unsupported comparison operator "${operator}".`);
    }
}

function evaluateNode(node: Node, environment: Map<string, unknown>, state: EvaluationState, options?: FGDynamicExpressionOptions): unknown {
    state.steps++;
    state.depth++;

    if (state.steps > MAX_EVALUATION_STEPS) {
        state.depth--;
        return fail('Expression is too complex.');
    }
    if (state.depth > MAX_EVALUATION_DEPTH) {
        state.depth--;
        return fail('Expression is nested too deeply.');
    }

    try {
        switch (node.type) {
            case 'Literal':
                return node.value;

            case 'Identifier': {
                if (!environment.has(node.name)) {
                    return fail(`Unknown identifier "${node.name}".`);
                }
                return assertSafeValue(environment.get(node.name));
            }

            case 'Member': {
                const object = evaluateNode(node.object, environment, state, options);
                if (object === OPTIONAL_SHORT_CIRCUIT) {
                    return object;
                }
                const key = normalizeOptional(evaluateNode(node.property, environment, state, options));
                return readMember(object, key, node.optional, state, options);
            }

            case 'Call': {
                let fn: unknown;
                let thisArg: unknown;
                let methodName: string | undefined;

                if (node.callee.type === 'Member') {
                    const object = evaluateNode(node.callee.object, environment, state, options);
                    if (object === OPTIONAL_SHORT_CIRCUIT) {
                        return object;
                    }
                    const key = normalizeOptional(evaluateNode(node.callee.property, environment, state, options));
                    fn = readMember(object, key, node.callee.optional, state, options);
                    thisArg = object;
                    methodName = String(key);
                } else {
                    fn = evaluateNode(node.callee, environment, state, options);
                    if (fn === OPTIONAL_SHORT_CIRCUIT) {
                        return fn;
                    }
                }

                if (fn === OPTIONAL_SHORT_CIRCUIT) {
                    return fn;
                }
                if (fn == null) {
                    if (node.optional) {
                        return OPTIONAL_SHORT_CIRCUIT;
                    }
                    return fail('Attempted to call a non-function value.');
                }
                if (typeof fn !== 'function') {
                    if (node.optional) {
                        return OPTIONAL_SHORT_CIRCUIT;
                    }
                    return fail('Attempted to call a non-function value.');
                }
                if (fn === Function || fn === eval) {
                    return fail('Calling global constructors is not allowed.');
                }

                // Direct calls (`$vm()`, interpreter arrows) use host-provided
                // capabilities. Member calls must be native built-ins,
                // interpreter-created arrows, or explicitly allowed methods.
                if (node.callee.type === 'Member') {
                    if (!isNativeFunction(fn)
                        && !isInterpreterFunction(fn)
                        && !isMethodAllowedForReceiver(methodName ?? '', thisArg, state, options)) {
                        return fail('Calling custom methods is not allowed.');
                    }
                } else {
                    // Only the genuine `$vm` capability may be called directly.
                    // A same-named arrow parameter must never unlock this path.
                    const isVmCall = node.callee.type === 'Identifier'
                        && node.callee.name === '$vm'
                        && fn === state.rootVm;
                    if (!isVmCall && !isInterpreterFunction(fn)) {
                        return fail('Calling custom functions is not allowed.');
                    }
                }

                const args: unknown[] = [];
                for (const argument of node.args) {
                    const value = normalizeOptional(evaluateNode(argument.value, environment, state, options));
                    if (argument.spread) {
                        const spread = spreadValues(value);
                        if (args.length + spread.length > MAX_SAFE_VALUE_NODES) {
                            return fail('Value is too large.');
                        }
                        for (const item of spread) {
                            args.push(item);
                        }
                    } else {
                        if (args.length >= MAX_SAFE_VALUE_NODES) {
                            return fail('Value is too large.');
                        }
                        args.push(value);
                    }
                }

                // Native higher-order methods and coercing methods must not
                // launder custom functions past the callee policy.
                assertSafeCallbackArguments(fn, args, options);
                assertSafeCoercion(fn, thisArg, args, options);
                assertSafeArrayMethodCall(fn, thisArg, args);

                // Bound native string builders before they allocate.
                if (fn === String.prototype.repeat) {
                    const count = args[0];
                    const source = String(thisArg ?? '');
                    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0
                        || count > MAX_REPEAT_COUNT || source.length * count > MAX_STRING_LENGTH) {
                        return fail('String repetition is too large.');
                    }
                }
                if ((fn === String.prototype.padStart || fn === String.prototype.padEnd)) {
                    const targetLength = args[0];
                    if (typeof targetLength === 'number' && targetLength > MAX_STRING_LENGTH) {
                        return fail('String padding is too large.');
                    }
                }
                if (fn === String.prototype.replace || fn === String.prototype.replaceAll) {
                    const search = args[0];
                    const replacement = args[1];

                    if (typeof thisArg === 'string' && typeof replacement === 'string') {
                        const sourceLength = thisArg.length;
                        const maxReplacementLength = maxExpandedReplacementLength(replacement, sourceLength);
                        const regexGlobal = isGlobalRegExpSearch(search);

                        if (regexGlobal !== null) {
                            // A global RegExp can match at most once per
                            // position (including empty matches); a non-global
                            // one matches at most once. The real match count is
                            // unknown until it runs, so bound it by the source
                            // length.
                            const matchCount = regexGlobal ? sourceLength + 1 : 1;
                            const growthPerMatch = Math.max(0, maxReplacementLength - 1);
                            if (growthPerMatch > 0 && sourceLength + matchCount * growthPerMatch > MAX_STRING_LENGTH) {
                                return fail('String replacement is too large.');
                            }
                        } else {
                            // Non-RegExp searches are coerced to strings by the
                            // native methods. Use the exact length for string
                            // searches and a conservative bound for other
                            // values (objects/symbols may coerce to anything,
                            // including the empty string).
                            const searchLength = typeof search === 'string'
                                ? search.length
                                : (search !== null && (typeof search === 'object' || typeof search === 'function' || typeof search === 'symbol')
                                    ? 0
                                    : 1);
                            const matchCount = fn === String.prototype.replaceAll
                                ? (searchLength === 0 ? sourceLength + 1 : Math.floor(sourceLength / searchLength))
                                : 1;
                            const growthPerMatch = maxReplacementLength - searchLength;

                            if (growthPerMatch > 0 && sourceLength + matchCount * growthPerMatch > MAX_STRING_LENGTH) {
                                return fail('String replacement is too large.');
                            }
                        }
                    }
                }

                // `replace`/`replaceAll` coerce the callback's return value.
                // Validate that value before the native method can invoke a
                // custom `toString`/`valueOf`/`Symbol.toPrimitive` hook, and
                // bound the accumulated output so a callback cannot allocate an
                // oversized result before the post-call length check.
                if ((fn === String.prototype.replace || fn === String.prototype.replaceAll)
                    && typeof args[1] === 'function') {
                    const replacement = args[1] as (...callbackArgs: unknown[]) => unknown;
                    let projectedLength = typeof thisArg === 'string' ? thisArg.length : 0;
                    args[1] = (...callbackArgs: unknown[]): unknown => {
                        const value = replacement(...callbackArgs);
                        assertSafeValueDeep(value);
                        assertSafeCoercionValue(value, options, false);
                        if (typeof value === 'symbol') {
                            return value;
                        }
                        const text = typeof value === 'string' ? value : String(value);
                        const match = callbackArgs[0];
                        const matchLength = typeof match === 'string' ? match.length : 0;
                        projectedLength += text.length - matchLength;
                        if (projectedLength > MAX_STRING_LENGTH) {
                            return fail('String replacement is too large.');
                        }
                        return text;
                    };
                }
                if (fn === Array.prototype.flatMap && typeof args[0] === 'function') {
                    const mapper = args[0] as (...callbackArgs: unknown[]) => unknown;
                    const mapperThisArg = args[1];
                    let projectedLength = 0;
                    args[0] = (...callbackArgs: unknown[]): unknown => {
                        const value = mapper.apply(mapperThisArg, callbackArgs);
                        let added = 1;
                        if (Array.isArray(value)) {
                            added = assertSafeArrayLike(value);
                        }
                        projectedLength += added;
                        if (projectedLength > MAX_SAFE_VALUE_NODES) {
                            return fail('Value is too large.');
                        }
                        return value;
                    };
                }
                if (fn === Array.prototype.join && Array.isArray(thisArg)) {
                    const separator = args[0];
                    if (separator === undefined || typeof separator === 'string') {
                        const separatorLength = typeof separator === 'string' ? separator.length : 1;
                        let totalLength = Math.max(0, thisArg.length - 1) * separatorLength;

                        for (let index = 0; index < thisArg.length; index++) {
                            const element = thisArg[index];
                            if (element == null) {
                                continue;
                            }
                            if (typeof element === 'string' || typeof element === 'number'
                                || typeof element === 'boolean' || typeof element === 'bigint') {
                                totalLength += String(element).length;
                            } else {
                                // Object coercion is checked separately and its size
                                // cannot be bounded without invoking the hook.
                                totalLength = -1;
                                break;
                            }
                            if (totalLength > MAX_STRING_LENGTH) {
                                return fail('Array join is too large.');
                            }
                        }

                        if (totalLength > MAX_STRING_LENGTH) {
                            return fail('Array join is too large.');
                        }
                    }
                }

                const result = (fn as (...args: unknown[]) => unknown).apply(thisArg, args);

                // Track view-model values produced by the genuine `$vm`
                // capability so root-scoped method grants work even when the
                // wrapper returns a fresh object on every call.
                if (fn === state.rootVm && result !== null
                    && (typeof result === 'object' || typeof result === 'function')) {
                    state.rootVmValues.add(result as object);
                }

                if (typeof result === 'string' && result.length > MAX_STRING_LENGTH) {
                    return fail('Expression result is too large.');
                }
                if (Array.isArray(result) && result.length > MAX_SAFE_VALUE_NODES) {
                    return fail('Value is too large.');
                }

                return assertSafeValue(result);
            }

            case 'Unary': {
                const argument = normalizeOptional(evaluateNode(node.argument, environment, state, options));
                switch (node.operator) {
                    case '!': return !argument;
                    case 'typeof': return typeof argument;
                    case '-':
                        if (typeof argument !== 'number' && typeof argument !== 'bigint') {
                            return fail('Unary "-" only supports numbers.');
                        }
                        return -argument;
                    case '+':
                        if (typeof argument !== 'number') {
                            return fail('Unary "+" only supports numbers.');
                        }
                        return +argument;
                    default:
                        return fail(`Unsupported unary operator "${node.operator}".`);
                }
            }

            case 'Binary': {
                const left = normalizeOptional(evaluateNode(node.left, environment, state, options));
                const right = normalizeOptional(evaluateNode(node.right, environment, state, options));

                switch (node.operator) {
                    case '===': return left === right;
                    case '!==': return left !== right;
                    case '==': return looseEquals(left, right);
                    case '!=': return !looseEquals(left, right);
                    case '+': return primitiveAdd(left, right);
                    case '-':
                    case '*':
                    case '/':
                    case '%':
                    case '**':
                        return numericOperation(node.operator, left, right);
                    case '<':
                    case '>':
                    case '<=':
                    case '>=':
                        return compareValues(node.operator, left, right);
                    default:
                        return fail(`Unsupported binary operator "${node.operator}".`);
                }
            }

            case 'Logical': {
                const left = normalizeOptional(evaluateNode(node.left, environment, state, options));
                switch (node.operator) {
                    case '&&': return left ? evaluateNode(node.right, environment, state, options) : left;
                    case '||': return left ? left : evaluateNode(node.right, environment, state, options);
                    case '??': return left == null ? evaluateNode(node.right, environment, state, options) : left;
                    default: return fail(`Unsupported logical operator "${node.operator}".`);
                }
            }

            case 'Conditional': {
                const test = normalizeOptional(evaluateNode(node.test, environment, state, options));
                return test
                    ? evaluateNode(node.consequent, environment, state, options)
                    : evaluateNode(node.alternate, environment, state, options);
            }

            case 'Array': {
                const values: unknown[] = [];
                for (const element of node.elements) {
                    const value = normalizeOptional(evaluateNode(element.value, environment, state, options));
                    if (element.spread) {
                        const spread = spreadValues(value);
                        if (values.length + spread.length > MAX_SAFE_VALUE_NODES) {
                            return fail('Value is too large.');
                        }
                        for (const item of spread) {
                            values.push(item);
                        }
                    } else {
                        if (values.length >= MAX_SAFE_VALUE_NODES) {
                            return fail('Value is too large.');
                        }
                        values.push(value);
                    }
                }
                return values;
            }

            case 'Object': {
                const result: Record<string, unknown> = {};
                for (const property of node.properties) {
                    if (property.spread) {
                        const source = normalizeOptional(evaluateNode(property.value, environment, state, options));
                        if (source == null || typeof source !== 'object') {
                            return fail('Object spread is only supported for objects.');
                        }
                        for (const key of Object.keys(source)) {
                            const descriptor = Object.getOwnPropertyDescriptor(source, key);
                            if (descriptor && 'value' in descriptor) {
                                defineSafeProperty(result, key, descriptor.value);
                            }
                        }
                        continue;
                    }

                    if (!property.key) {
                        return fail('Invalid object property.');
                    }

                    const key = property.computed
                        ? normalizeOptional(evaluateNode(property.key, environment, state, options))
                        : (property.key as { type: 'Literal'; value: unknown }).value;

                    if (typeof key !== 'string' && typeof key !== 'number') {
                        return fail('Object keys must be strings or numbers.');
                    }

                    defineSafeProperty(result, String(key), normalizeOptional(evaluateNode(property.value, environment, state, options)));
                }
                return result;
            }

            case 'Arrow': {
                const params = node.params;
                const body = node.body;
                const closure = new Map(environment);

                const arrowFunction = function evaluateArrowFunction(...args: unknown[]): unknown {
                    const local = new Map(closure);
                    params.forEach((parameter: string, index: number): void => {
                        local.set(parameter, args[index]);
                    });
                    return normalizeOptional(evaluateNode(body, local, state, options));
                };

                INTERPRETER_FUNCTIONS.add(arrowFunction);
                return arrowFunction;
            }

            default:
                return fail('Unsupported expression node.');
        }
    } finally {
        state.depth--;
    }
}

/**
 * Evaluates a configuration expression without ever compiling it as JavaScript.
 *
 * Only the identifiers provided in `variables` are visible. Any unsupported
 * construct throws an `FGDynamicExpressionError`; callers should treat that as
 * an invalid expression and fall back to the literal value.
 *
 * `options` controls whether custom view-model methods may be invoked. Native
 * built-ins are always available; host objects are never accessible.
 */
export function evaluateSafeExpression(
    source: string,
    variables: Record<string, unknown> = {},
    options?: FGDynamicExpressionOptions
): unknown {
    if (typeof source !== 'string') {
        fail('Expression must be a string.');
    }
    if (source.length === 0) {
        fail('Expression is empty.');
    }
    if (source.length > MAX_SOURCE_LENGTH) {
        fail('Expression is too long.');
    }

    const parser = new ExpressionParser(tokenize(source));
    const ast = parser.parse();
    const environment = new Map<string, unknown>();

    for (const [key, value] of Object.entries(variables)) {
        environment.set(key, value);
    }

    const state: EvaluationState = {
        steps: 0,
        depth: 0,
        rootVm: variables['$vm'],
        rootVmValues: new WeakSet<object>()
    };

    return assertSafeValueDeep(normalizeOptional(evaluateNode(ast, environment, state, options)));
}
