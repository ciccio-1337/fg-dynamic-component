
/** Matches `$vm`, `$event` and the `$ev` alias as identifiers, not substrings. */
const EXPRESSION_CONTEXT_PATTERN = /\$(?:vm|event|ev)\b/;

/**
 * Normalizes boolean-ish configuration values. `false`, `'false'`, `0`,
 * `'0'`, `''`, `null` and `undefined` are false; everything else is true.
 */
export function toBoolean(value: unknown): boolean {
    if (typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'number') {
        return value !== 0 && !Number.isNaN(value);
    }
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        return normalized !== '' && normalized !== 'false' && normalized !== '0'
            && normalized !== 'null' && normalized !== 'undefined';
    }
    return value != null;
}

export function toNumber(value: unknown): number | undefined {
    if (typeof value === 'string' && value.trim() !== '') {
        value = Number(value);
    }
    return typeof value === 'number' && !Number.isNaN(value) ? value : undefined;
}

/**
 * True when a string expression was returned verbatim because its `$vm` or
 * `$event` context was not available. Such values must not be treated as
 * literal booleans/attributes/control names.
 */
export function isUnresolvedExpression(source: unknown, result: unknown): boolean {
    return typeof source === 'string'
        && result === source
        && EXPRESSION_CONTEXT_PATTERN.test(source);
}
