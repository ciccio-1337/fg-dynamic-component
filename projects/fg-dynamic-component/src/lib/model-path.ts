export const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_PATH_DEPTH = 32;
const MAX_PATH_SEGMENT_LENGTH = 128;

/**
 * Parses a dot/bracket path. Returns `null` when the path is malformed or
 * contains prototype-related segments (`__proto__`, `prototype`,
 * `constructor`), which protects both the view model and `FormGroup`.
 */
export function parsePath(property: Array<string> | string | null | undefined): string[] | null {
    if (property == null) {
        return null;
    }

    let pathArray: string[] | null = null;

    if (Array.isArray(property)) {
        pathArray = property
            .filter((segment: unknown): boolean => segment != null && segment !== '')
            .map((segment: unknown): string => String(segment));
    } else if (typeof property === 'string') {
        pathArray = parseStringPath(property);
    }

    if (!pathArray || pathArray.length === 0 || pathArray.length > MAX_PATH_DEPTH) {
        return null;
    }

    for (const segment of pathArray) {
        if (segment.length === 0 || segment.length > MAX_PATH_SEGMENT_LENGTH) {
            return null;
        }
        if (FORBIDDEN_PATH_SEGMENTS.has(segment.toLowerCase())) {
            return null;
        }
    }

    return pathArray;
}

/**
 * Strictly parses `a.b`, `a[0]`, `a['b']` and `a["b"]`. Unbalanced brackets,
 * empty segments and stray characters are rejected instead of being silently
 * ignored.
 */
function parseStringPath(property: string): string[] | null {
    const source = property.trim();
    if (source.length === 0) {
        return null;
    }

    const segments: string[] = [];
    let index = 0;
    let expectingSegment = true;

    while (index < source.length) {
        const character = source[index];

        if (character === '.') {
            if (expectingSegment) {
                return null;
            }
            expectingSegment = true;
            index++;
            continue;
        }

        if (character === '[') {
            index++;
            let value = '';

            if (source[index] === '"' || source[index] === "'") {
                const quote = source[index];
                index++;
                let closed = false;

                while (index < source.length) {
                    const current = source[index];
                    if (current === '\\') {
                        if (index + 1 >= source.length) {
                            return null;
                        }
                        value += source[index + 1];
                        index += 2;
                        continue;
                    }
                    if (current === quote) {
                        index++;
                        closed = true;
                        break;
                    }
                    value += current;
                    index++;
                }

                if (!closed) {
                    return null;
                }
            } else {
                const start = index;
                while (index < source.length && source[index] !== ']') {
                    if (source[index] === '[' || source[index] === '.') {
                        return null;
                    }
                    value += source[index];
                    index++;
                }
                if (index === start) {
                    return null;
                }
                value = value.trim();
            }

            if (source[index] !== ']' || value.length === 0) {
                return null;
            }

            index++;
            segments.push(value);
            expectingSegment = false;
            continue;
        }

        if (!expectingSegment) {
            return null;
        }

        let value = '';
        while (index < source.length && source[index] !== '.' && source[index] !== '[') {
            value += source[index];
            index++;
        }

        if (value.length === 0) {
            return null;
        }

        segments.push(value);
        expectingSegment = false;
    }

    if (expectingSegment) {
        return null;
    }

    return segments;
}
