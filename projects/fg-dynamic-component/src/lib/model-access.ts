import { logError } from './logging';
import { parsePath } from './model-path';

export function defineOwn(target: object, key: string, value: unknown): void {
    Object.defineProperty(target, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true
    });
}

/**
 * Only plain objects and arrays may be traversed/written by form
 * synchronization. This prevents writes into class instances, services and
 * DOM objects referenced by the view model.
 */
export function isMutableContainer(value: unknown, allowClassInstances = false): boolean {
    if (value == null || typeof value !== 'object') {
        return false;
    }
    if (Array.isArray(value)) {
        return true;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
        return true;
    }
    // Opt-in: user-defined classes only. Built-ins (Map, Date, …) and DOM objects
    // report their own tag and are still rejected.
    return allowClassInstances && hasPlainObjectTag(value);
}

/**
 * Checks for `[object Object]` without invoking a user-defined
 * `Symbol.toStringTag` accessor: walk descriptors first and reject accessor or
 * non-`Object` tags before falling back to `Object.prototype.toString`.
 */
function hasPlainObjectTag(value: object): boolean {
    let current: object | null = value;
    while (current !== null) {
        const descriptor = Object.getOwnPropertyDescriptor(current, Symbol.toStringTag);
        if (descriptor) {
            return 'value' in descriptor && descriptor.value === 'Object';
        }
        current = Object.getPrototypeOf(current);
    }
    return Object.prototype.toString.call(value) === '[object Object]';
}

/** True when writing `key` would shadow an accessor or method of the class. */
function isClassMember(target: object, key: string): boolean {
    return !Array.isArray(target) && !Object.hasOwn(target, key) && key in target;
}

/**
 * Clones only the containers along `path`, sharing every other subtree.
 * Accessor properties are preserved without being invoked.
 */
export function cloneAlongPathForMutation(value: unknown, path: string[], allowClassInstances = false): unknown {
    if (path.length === 0 || !isMutableContainer(value, allowClassInstances)) {
        return value;
    }

    const copy = cloneContainerShallow(value as object);
    if (path.length === 1) {
        return copy;
    }

    const descriptor = Object.getOwnPropertyDescriptor(value as object, path[0]);
    if (!descriptor || !('value' in descriptor)) {
        return copy;
    }

    const child = descriptor.value;
    if (child == null || !isMutableContainer(child, allowClassInstances)) {
        return copy;
    }

    defineOwn(copy, path[0], cloneAlongPathForMutation(child, path.slice(1), allowClassInstances));
    return copy;
}

/** Shallow-copies own descriptors without invoking getters. */
export function cloneContainerShallow(value: object): Record<string, unknown> {
    const prototype = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
        // Keep the class and every own property, including non-enumerable ones,
        // but make data properties writable/configurable on the clone so a
        // frozen source does not block the write.
        const copy = Object.create(prototype) as Record<PropertyKey, unknown>;
        for (const key of Reflect.ownKeys(value)) {
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (!descriptor) {
                continue;
            }
            if ('value' in descriptor) {
                Object.defineProperty(copy, key, {
                    value: descriptor.value,
                    writable: true,
                    enumerable: descriptor.enumerable,
                    configurable: true
                });
            } else {
                Object.defineProperty(copy, key, descriptor);
            }
        }
        return copy as Record<string, unknown>;
    }

    const copy: any = Array.isArray(value) ? [] : {};

    for (const key of Object.keys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor) {
            continue;
        }
        if ('value' in descriptor) {
            defineOwn(copy, key, descriptor.value);
        } else {
            Object.defineProperty(copy, key, descriptor);
        }
    }

    if (Array.isArray(value)) {
        copy.length = value.length;
    }

    return copy;
}

/**
 * Gets the value at path of object. Missing paths and accessor properties
 * return the defaultValue. When `preserveNullish` is true, a stored `null`
 * or `undefined` at the final segment is returned as-is instead of being
 * replaced by the default value.
 * Only own properties are read; prototype-chain reads are blocked.
 * @param model The object.
 * @param property The path.
 * @param defaultValue The value returned for a missing path.
 * @param preserveNullish Whether a stored nullish final value is preserved.
 */
export function getModelPropertyValue(
    model: unknown,
    property: Array<string> | string,
    defaultValue: unknown,
    preserveNullish = false
): unknown {
    if (model == null) {
        return defaultValue;
    }

    const pathArray = parsePath(property);
    if (!pathArray) {
        return defaultValue;
    }

    try {
        let current: unknown = model;

        for (let index = 0; index < pathArray.length; index++) {
            const key = pathArray[index];
            if (current == null) {
                return defaultValue;
            }
            const container = Object(current) as Record<string, unknown>;
            if (!Object.hasOwn(container, key)) {
                return defaultValue;
            }
            const descriptor = Object.getOwnPropertyDescriptor(container, key);
            if (!descriptor || !('value' in descriptor)) {
                // Never execute a getter from the view model.
                return defaultValue;
            }
            current = descriptor.value;
            if (index === pathArray.length - 1) {
                return (preserveNullish || current != null) ? current : defaultValue;
            }
        }

        return (preserveNullish || current != null) ? current : defaultValue;
    } catch {
        return defaultValue;
    }
}

/**
 * Sets the value at path of object. If a portion of path doesn't exist, it's created.
 * Arrays are created for missing index properties while objects are created for all other missing properties.
 * Only own properties are traversed and written; prototype-related segments are rejected.
 * This method mutates object.
 * @param model The object.
 * @param property The path.
 * @param value The value.
 * @returns True when the value was written, false when the path is invalid or
 *          the write was blocked (accessors, class members, non-mutable values).
 */
export function setModelPropertyValue(
    model: unknown,
    property: Array<string> | string,
    value: unknown,
    allowClassInstances = false
): boolean {
    if (model == null) {
        return false;
    }

    const pathArray = parsePath(property);
    if (!pathArray) {
        return false;
    }

    try {
        let current: any = model;

        for (let index = 0; index < pathArray.length; index++) {
            const key = pathArray[index];
            const isLast = index === pathArray.length - 1;

            if (!isMutableContainer(current, allowClassInstances) || isClassMember(current, key)) {
                return false;
            }

            if (isLast) {
                const descriptor = Object.getOwnPropertyDescriptor(current, key);
                if (descriptor && !('value' in descriptor)) {
                    // Never overwrite an accessor (which could run its setter).
                    return false;
                }
                defineOwn(current, key, value);
                return true;
            }

            const isNumericKey = /^\d+$/.test(key);
            let existing: unknown;

            if (Object.hasOwn(current, key)) {
                const descriptor = Object.getOwnPropertyDescriptor(current, key);
                if (!descriptor || !('value' in descriptor)) {
                    // Never traverse or overwrite an accessor property.
                    return false;
                }
                existing = descriptor.value;
            }

            if (existing == null) {
                // Create array if key is numeric, otherwise object.
                const next: unknown = isNumericKey ? [] : {};
                defineOwn(current, key, next);
                current = next;
            } else if (isNumericKey && !Array.isArray(existing)) {
                // Preserve existing objects with numeric keys instead of
                // discarding their data by replacing them with an array.
                if (existing !== null && typeof existing === 'object') {
                    current = existing;
                } else {
                    return false;
                }
            } else if (!isNumericKey && typeof existing !== 'object') {
                const next: Record<string, unknown> = {};
                defineOwn(current, key, next);
                current = next;
            } else {
                current = existing;
            }
        }

        return false;
    } catch (error) {
        logError('Error setting model property value.', error);
        return false;
    }
}

/** Bounded structural comparison used to detect real view-model changes. */
export function valuesEqual(left: unknown, right: unknown, depth = 0): boolean {
    if (Object.is(left, right)) {
        return true;
    }
    if (depth >= 8 || left == null || right == null
        || typeof left !== 'object' || typeof right !== 'object') {
        return false;
    }
    if (Array.isArray(left) !== Array.isArray(right)) {
        return false;
    }
    const leftPrototype = Object.getPrototypeOf(left);
    if (leftPrototype !== Object.getPrototypeOf(right)) {
        return false;
    }
    if (Array.isArray(left)) {
        if ((left as unknown[]).length !== (right as unknown[]).length) {
            return false;
        }
    } else if (leftPrototype !== Object.prototype && leftPrototype !== null) {
        // Distinct Date/Map/Set/class instances carry state outside
        // enumerable own keys, so they are only equal by identity.
        return false;
    }

    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) {
        return false;
    }

    for (const key of leftKeys) {
        if (!Object.hasOwn(right, key)) {
            return false;
        }
        const leftDescriptor = Object.getOwnPropertyDescriptor(left, key);
        const rightDescriptor = Object.getOwnPropertyDescriptor(right, key);
        if (!leftDescriptor || !rightDescriptor || !('value' in leftDescriptor) || !('value' in rightDescriptor)) {
            return false;
        }
        if (!valuesEqual(leftDescriptor.value, rightDescriptor.value, depth + 1)) {
            return false;
        }
    }
    return true;
}
