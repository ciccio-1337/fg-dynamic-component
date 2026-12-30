export const MAX_PATTERN_LENGTH = 512;
/**
 * Input length accepted by a pattern, indexed by the number of wide quantifiers:
 * backtracking grows roughly as length^count, so more quantifiers get less input.
 */
const MAX_INPUT_BY_WIDE_QUANTIFIERS: readonly number[] = [1024, 1024, 1024, 256, 100];
/** Product of the choices offered by `?` and narrow `{m,n}` quantifiers. */
const MAX_NARROW_QUANTIFIER_CHOICES = 1024;

/**
 * Conservative scanner for regular expressions with nested/ambiguous
 * quantifiers (e.g. `(a+)+`, `(\d+(?:\d+)?)+`, `(a*)*`, `(\d+){2,}`) and
 * quantified alternations (e.g. `(a|aa)+`, `(\w|\d)+`) that can cause
 * exponential backtracking.
 *
 * Groups are tracked with an explicit stack, so nested groups and optional
 * inner quantifiers are detected instead of relying on a single regex.
 * This is still a heuristic: it errs on the side of rejecting ambiguous
 * constructs rather than allowing a catastrophic pattern through.
 */
export function isUnsafeRegex(source: string): boolean {
    if (source.length > MAX_PATTERN_LENGTH) {
        return true;
    }

    interface GroupState {
        hasQuantifier: boolean;
        hasAlternation: boolean;
    }

    const stack: GroupState[] = [{ hasQuantifier: false, hasAlternation: false }];
    let inCharacterClass = false;

    const isQuantifierAt = (index: number): boolean => {
        const character = source[index];
        if (character === '+' || character === '*') {
            return true;
        }
        if (character !== '{') {
            return false;
        }
        const match = /^\{\d+(?:,\d*)?\}/.exec(source.slice(index));
        if (!match) {
            return false;
        }
        // Very large bounded repetitions are also a CPU/memory hazard.
        const bounds = /^\{(\d+)(?:,(\d*))?\}/.exec(match[0]);
        if (bounds) {
            const upper = bounds[2] === undefined || bounds[2] === '' ? Infinity : Number(bounds[2]);
            if (Number.isFinite(upper) && upper > 10000) {
                return true;
            }
        }
        return true;
    };

    for (let index = 0; index < source.length; index++) {
        const character = source[index];

        if (character === '\\') {
            const next = source[index + 1];
            if (next && /[1-9]/.test(next)) {
                let cursor = index + 2;
                while (cursor < source.length && /\d/.test(source[cursor])) {
                    cursor++;
                }
                if (isQuantifierAt(cursor)) {
                    return true;
                }
            }
            index++;
            continue;
        }

        if (inCharacterClass) {
            if (character === ']') {
                inCharacterClass = false;
            }
            continue;
        }

        if (character === '[') {
            inCharacterClass = true;
            continue;
        }

        if (character === '(') {
            stack.push({ hasQuantifier: false, hasAlternation: false });
            // Skip the `?` of `(?:`, `(?=`, `(?!`, `(?<=`, `(?<!` and
            // named capture group prefixes.
            if (source[index + 1] === '?') {
                index++;
            }
            continue;
        }

        if (character === ')') {
            const group = stack.pop();
            if (group) {
                const quantified = isQuantifierAt(index + 1);
                if (quantified && (group.hasQuantifier || group.hasAlternation)) {
                    return true;
                }

                const parent = stack[stack.length - 1];
                if (parent) {
                    if (quantified || group.hasQuantifier) {
                        parent.hasQuantifier = true;
                    }
                    if (group.hasAlternation) {
                        parent.hasAlternation = true;
                    }
                }
            }
            continue;
        }

        if (character === '|') {
            stack[stack.length - 1].hasAlternation = true;
            continue;
        }

        if (character === '+' || character === '*' || character === '{' || character === '?') {
            // `?` is a quantifier when it follows a token, but not when it
            // belongs to a group prefix (`(?:`, `(?=`, …).
            if (character === '?' && source[index - 1] === '(') {
                continue;
            }
            if (character === '{' && !/^\{\d+(?:,\d*)?\}/.test(source.slice(index))) {
                continue;
            }
            if (character === '{' && isQuantifierAt(index)) {
                const bounds = /^\{(\d+)(?:,(\d*))?\}/.exec(source.slice(index));
                const upper = bounds && bounds[2] !== undefined && bounds[2] !== '' ? Number(bounds[2]) : Infinity;
                if (Number.isFinite(upper) && upper > 10000) {
                    return true;
                }
            }
            stack[stack.length - 1].hasQuantifier = true;
        }
    }

    return false;
}

/**
 * Returns the longest input the pattern may be tested against. `0` means only
 * empty input may be tested; callers must keep the validator installed and
 * reject longer values instead of dropping validation.
 */
export function maxPatternInputLength(source: string): number {
    // Drop escapes, character classes and group prefixes so only operators remain.
    const operators = source
        .replace(/\\./g, 'x')
        .replace(/\[[^\]]*\]/g, 'x')
        .replace(/\(\?(?:<[=!]|<[^>]*>|[:=!])/g, '(');

    let wide = 0;
    let choices = 1;
    // The trailing `\??` consumes the lazy modifier.
    for (const [, token, min, comma, max] of operators.matchAll(/([*+?]|\{(\d+)(,(\d*))?\})\??/g)) {
        if (token === '*' || token === '+' || (comma !== undefined && max === '')) {
            wide++;
            continue;
        }
        const range = token === '?' ? 1 : comma === undefined ? 0 : Number(max) - Number(min);
        if (range > 10) {
            wide++;
        } else {
            choices *= range + 1;
        }
    }

    return choices > MAX_NARROW_QUANTIFIER_CHOICES ? 0 : MAX_INPUT_BY_WIDE_QUANTIFIERS[wide] ?? 0;
}
