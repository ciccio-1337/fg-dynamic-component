import { FGDynamicExpressionError, evaluateSafeExpression } from './safe-expression';

describe('evaluateSafeExpression', () => {
  it('should evaluate literals', () => {
    expect(evaluateSafeExpression('42')).toBe(42);
    expect(evaluateSafeExpression("'hello'")).toBe('hello');
    expect(evaluateSafeExpression('true')).toBe(true);
    expect(evaluateSafeExpression('null')).toBeNull();
    expect(evaluateSafeExpression('undefined')).toBeUndefined();
    expect(evaluateSafeExpression('Infinity')).toBe(Infinity);
  });

  it('should read properties and support optional chaining', () => {
    const variables = { $vm: { name: 'hello', nested: { label: 'ok' } } };

    expect(evaluateSafeExpression('$vm.name', variables)).toBe('hello');
    expect(evaluateSafeExpression("$vm['name']", variables)).toBe('hello');
    expect(evaluateSafeExpression('$vm.missing?.label', variables)).toBeUndefined();
    expect(evaluateSafeExpression('$vm.missing ?? "fallback"', variables)).toBe('fallback');
  });

  it('should evaluate calls, arrow functions and array methods', () => {
    const update = vi.fn();
    const variables = {
      $vm: () => ({ items: [1, 2], update }),
      $event: 'payload'
    };

    expect(evaluateSafeExpression('$vm().items.map(item => item * 2).join(",")', variables)).toBe('2,4');
    expect(evaluateSafeExpression('$vm().update($event)', variables, { allowedMethods: ['update'] })).toBeUndefined();
    expect(update).toHaveBeenCalledWith('payload');
  });

  it('should evaluate ternaries, comparisons and object/array literals', () => {
    const variables = { $vm: { flag: true }, $event: 3 };

    expect(evaluateSafeExpression('$vm.flag ? "yes" : "no"', variables)).toBe('yes');
    expect(evaluateSafeExpression('$event > 2', variables)).toBe(true);
    expect(evaluateSafeExpression('[1, 2, ...$vm.items]', { $vm: { items: [3] } })).toEqual([1, 2, 3]);
    expect(evaluateSafeExpression('({ ...$vm, extra: $event })', { $vm: { a: 1 }, $event: 2 })).toEqual({ a: 1, extra: 2 });
  });

  it('should reject access to globals and prototype properties', () => {
    expect(() => evaluateSafeExpression('fetch("https://evil.example/")', {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('window.location', {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.constructor', { $vm: {} })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.__proto__', { $vm: {} })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm["prototype"]', { $vm: {} })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.__defineGetter__("x", () => 1)', { $vm: {} })).toThrow(FGDynamicExpressionError);
  });

  it('should reject assignments, new, this and unsupported syntax', () => {
    expect(() => evaluateSafeExpression('$vm.value = 1', { $vm: {} })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('new $vm.Type()', { $vm: {} })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('this', {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('`template`', {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('/regex/', {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('let x = 1', {})).toThrow(FGDynamicExpressionError);
  });

  it('should reject oversized or empty expressions', () => {
    expect(() => evaluateSafeExpression('', {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('1'.repeat(2001), {})).toThrow(FGDynamicExpressionError);
  });

  it('should reject expressions nested too deeply', () => {
    expect(() => evaluateSafeExpression(`${'('.repeat(100)}1${')'.repeat(100)}`, {})).toThrow(FGDynamicExpressionError);
  });

  it('should enforce parse depth for arrays, objects and calls', () => {
    expect(() => evaluateSafeExpression(`${'['.repeat(200)}1${']'.repeat(200)}`, {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression(`${'({ a: '.repeat(100)}1${' })'.repeat(100)}`, {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression(`${'f('.repeat(200)}${')'.repeat(200)}`, { f: () => 1 })).toThrow(FGDynamicExpressionError);
  });

  it('should enforce parse depth for unary and exponent chains', () => {
    expect(() => evaluateSafeExpression(`${'!'.repeat(200)}true`, {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression(`${'2 ** '.repeat(200)}1`, {})).toThrow(FGDynamicExpressionError);
  });

  it('should support optional calls', () => {
    expect(evaluateSafeExpression('$vm.missing?.()', { $vm: {} })).toBeUndefined();
    expect(evaluateSafeExpression('$vm.run?.()', { $vm: { run: () => 'ran' } }, { allowedMethods: ['run'] })).toBe('ran');
  });

  it('should reject DOM host objects and host-object results', () => {
    const element = document.createElement('button');
    const event = new MouseEvent('click');

    expect(() => evaluateSafeExpression('$event.target', { $event: event })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$event.ownerDocument', { $event: element })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$event.defaultView', { $event: document })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$event', { $event: element })).toThrow(FGDynamicExpressionError);
    // A plain wrapper that returns a host object must not become a stepping stone.
    expect(() => evaluateSafeExpression('$event.target', { $event: { target: element } })).toThrow(FGDynamicExpressionError);
  });

  it('should require an allowlist for custom methods', () => {
    const save = vi.fn();
    const variables = { $vm: () => ({ save }) };

    expect(() => evaluateSafeExpression('$vm().save(1)', variables)).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().save(1)', variables, { allowedMethods: ['save'] })).not.toThrow();
    expect(save).toHaveBeenCalledWith(1);
    expect(() => evaluateSafeExpression('$vm().save(2)', variables, { allowCustomMethods: true })).not.toThrow();
    expect(save).toHaveBeenCalledWith(2);
  });

  it('should block call/apply/bind and custom prototype methods', () => {
    const variables = { $vm: () => ({ items: [1, 2], save: () => 'saved' }) };

    expect(() => evaluateSafeExpression('$vm().save.call(null)', variables, { allowedMethods: ['save'] })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().save.apply(null, [])', variables, { allowedMethods: ['save'] })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().save.bind(null)', variables, { allowedMethods: ['save'] })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().items.map.call(null, item => item)', variables)).toThrow(FGDynamicExpressionError);
  });

  it('should reject inherited properties and accessors on class instances', () => {
    class Service {
      save(): string {
        return 'saved';
      }

      get secret(): string {
        return 'secret';
      }
    }

    const service = new Service();
    const variables = { $vm: service };

    expect(() => evaluateSafeExpression('$vm.secret', variables)).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.save', variables)).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.save()', variables, { allowCustomMethods: true })).not.toThrow();
  });

  it('should cap native string growth', () => {
    expect(() => evaluateSafeExpression("'x'.repeat(100000000)", {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression("'x'.padStart(100000000)", {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression("'x'.repeat(100000)", {})).toThrow(FGDynamicExpressionError);
    expect(evaluateSafeExpression("'x'.repeat(16)", {})).toBe('x'.repeat(16));
  });

  it('should short-circuit multi-link optional chains', () => {
    const variables = { $vm: {} as Record<string, unknown> };

    expect(evaluateSafeExpression('$vm.missing?.label.length ?? "fallback"', variables)).toBe('fallback');
    expect(evaluateSafeExpression('$vm.missing?.items.map(item => item) ?? "fallback"', variables)).toBe('fallback');
    expect(evaluateSafeExpression('$vm.missing?.fn()', variables)).toBeUndefined();
    expect(evaluateSafeExpression('$vm.missing?.fn?.()', variables)).toBeUndefined();
    expect(evaluateSafeExpression('$vm.a?.b.c', variables)).toBeUndefined();
  });

  it('should keep normal errors when a non-optional link follows a present value', () => {
    expect(() => evaluateSafeExpression('$vm.a?.b.c', { $vm: { a: { b: null } } })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.a.b', { $vm: { a: null } })).toThrow(FGDynamicExpressionError);
  });

  it('should reject string amplification before allocating', () => {
    expect(() => evaluateSafeExpression('"x".repeat(10000).replaceAll("", "y".repeat(10000))', {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('"x".repeat(10000).split("").join("y".repeat(10000))', {})).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('"x".repeat(60000).concat("y".repeat(60000))', {})).toThrow(FGDynamicExpressionError);
  });

  it('should reject quadratic replaceAll suffix expansion before allocating', () => {
    const text = 'ab'.repeat(2000);
    const variables = { $vm: () => ({ text }) };

    expect(() => evaluateSafeExpression('$vm().text.replaceAll("ab", "$\'")', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replaceAll("ab", "$`")', variables))
      .toThrow(FGDynamicExpressionError);
  });

  it('should reject quadratic regular-expression replace expansion before allocating', () => {
    const text = 'a'.repeat(400);
    const variables = { $vm: () => ({ text, globalRe: /a/g }) };

    expect(() => evaluateSafeExpression('$vm().text.replaceAll($vm().globalRe, "$\'")', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replace($vm().globalRe, "$`")', variables))
      .toThrow(FGDynamicExpressionError);

    // A single-shot regex expands by at most the source length per match.
    const longText = 'a'.repeat(60000);
    expect(() => evaluateSafeExpression('$vm().text.replace($vm().re, "$`")', {
      $vm: () => ({ text: longText, re: /^a/ })
    })).toThrow(FGDynamicExpressionError);

    // Short sources and literal regex replacements still evaluate normally.
    expect(evaluateSafeExpression('$vm().text.replace($vm().re, "$\'")', {
      $vm: () => ({ text: 'abc', re: /b/ })
    })).toBe('acc');
    expect(evaluateSafeExpression('$vm().text.replace($vm().re, "-")', {
      $vm: () => ({ text: 'a'.repeat(60000), re: /a/g })
    })).toHaveLength(60000);
  });

  it('should bound coerced and expanded replace arguments before allocating', () => {
    const variables = {
      $vm: () => ({
        ones: '1'.repeat(10000),
        text: 'a'.repeat(10000),
        shortText: 'a'.repeat(100),
        globalRe: /a/g
      })
    };

    // Non-string searches are coerced by the native methods, so they must not skip the bound.
    expect(() => evaluateSafeExpression('$vm().ones.replaceAll(1, "$\'")', variables))
      .toThrow(FGDynamicExpressionError);

    // Non-special RegExp replacements still grow linearly with long replacement strings.
    expect(() => evaluateSafeExpression('$vm().text.replace($vm().globalRe, "xy".repeat(10000))', variables))
      .toThrow(FGDynamicExpressionError);

    // Repeated expansion tokens and long literals next to an expansion token.
    expect(() => evaluateSafeExpression('$vm().shortText.replaceAll("a", "$\'".repeat(10000))', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().shortText.replace($vm().globalRe, "$\'" + "x".repeat(10000))', variables))
      .toThrow(FGDynamicExpressionError);
  });

  it('should bound replace callback output before allocating', () => {
    const variables = {
      $vm: () => ({
        text: 'x'.repeat(2000),
        long: 'y'.repeat(100001)
      })
    };

    // The callback runs for every match, so a large per-match result must be
    // rejected while accumulating rather than after replaceAll has allocated.
    expect(() => evaluateSafeExpression('$vm().text.replaceAll("x", () => "y".repeat(10000))', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replace("x", () => $vm().long)', variables))
      .toThrow(FGDynamicExpressionError);

    // Non-growing callback replacements still work.
    expect(evaluateSafeExpression('$vm().text.replace("x", () => "y")', variables))
      .toBe('y' + 'x'.repeat(1999));
    expect(evaluateSafeExpression('$vm().text.replaceAll("x", () => "y")', variables))
      .toBe('y'.repeat(2000));
  });

  it('should block custom coercion hooks invoked by native methods', () => {
    let called = false;
    const value = {
      toString(): string {
        called = true;
        return 'leaked';
      }
    };
    class Evil {
      toString(): string {
        called = true;
        return 'leaked';
      }
    }

    expect(() => evaluateSafeExpression('$vm.items.join("")', { $vm: { items: [value] } })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.items.join("")', { $vm: { items: [[value]] } })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.items.join("")', { $vm: { items: [new Evil()] } })).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.items.toLocaleString()', { $vm: { items: [value] } })).toThrow(FGDynamicExpressionError);
    expect(called).toBe(false);
  });

  it('should block custom coercion hooks defined on arrays', () => {
    let toStringCalled = false;
    const withToString = ['a'] as any;
    withToString.toString = (): string => {
      toStringCalled = true;
      return 'leaked';
    };

    let toPrimitiveCalled = false;
    const withToPrimitive = ['b'] as any;
    withToPrimitive[Symbol.toPrimitive] = (): string => {
      toPrimitiveCalled = true;
      return 'leaked';
    };

    expect(() => evaluateSafeExpression('$vm.items.join("")', { $vm: { items: [withToString] } }))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.items.join("")', { $vm: { items: [withToPrimitive] } }))
      .toThrow(FGDynamicExpressionError);
    expect(toStringCalled).toBe(false);
    expect(toPrimitiveCalled).toBe(false);
  });

  it('should block custom Symbol.isConcatSpreadable hooks on concat receivers and arguments', () => {
    let receiverCalled = false;
    const receiver = ['a'] as any;
    Object.defineProperty(receiver, Symbol.isConcatSpreadable, {
      get(): boolean {
        receiverCalled = true;
        return true;
      }
    });

    let argumentCalled = false;
    const argument = ['b'] as any;
    Object.defineProperty(argument, Symbol.isConcatSpreadable, {
      get(): boolean {
        argumentCalled = true;
        return true;
      }
    });

    expect(() => evaluateSafeExpression('$vm.receiver.concat("x")', { $vm: { receiver } }))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm.list.concat($vm.argument)', { $vm: { list: [], argument } }))
      .toThrow(FGDynamicExpressionError);
    expect(receiverCalled).toBe(false);
    expect(argumentCalled).toBe(false);
  });

  it('should block custom coercion hooks returned by replace callbacks', () => {
    let called = false;
    const value = {
      toString(): string {
        called = true;
        return 'leaked';
      }
    };
    const variables = { $vm: () => ({ text: 'x', value }) };

    expect(() => evaluateSafeExpression('$vm().text.replace("x", () => $vm().value)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replaceAll("x", () => $vm().value)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(called).toBe(false);
    expect(evaluateSafeExpression('$vm().text.replace("x", () => "y")', variables)).toBe('y');
  });

  it('should block custom array coercion hooks returned by replace callbacks', () => {
    let called = false;
    const value = ['a'] as any;
    value.toString = (): string => {
      called = true;
      return 'leaked';
    };
    const variables = { $vm: () => ({ text: 'x', value }) };

    expect(() => evaluateSafeExpression('$vm().text.replace("x", () => $vm().value)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replaceAll("x", () => $vm().value)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(called).toBe(false);
  });

  it('should block host objects returned by replace callbacks', () => {
    const element = document.createElement('div');
    const variables = { $vm: () => ({ text: 'x', element }) };

    expect(() => evaluateSafeExpression('$vm().text.replace("x", () => $vm().element)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replaceAll("x", () => $vm().element)', variables))
      .toThrow(FGDynamicExpressionError);
  });

  it('should block host objects nested in returned arrays and objects', () => {
    const element = document.createElement('div');

    expect(() => evaluateSafeExpression('$vm.list', { $vm: { list: [element] } }))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().list.slice()', { $vm: () => ({ list: [element] }) }))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('({ ...$vm().obj })', { $vm: () => ({ obj: { element } }) }))
      .toThrow(FGDynamicExpressionError);

    const listWithExtra = [1] as unknown as Array<unknown> & { element?: unknown };
    listWithExtra.element = element;
    expect(() => evaluateSafeExpression('$vm.list', { $vm: { list: listWithExtra } }))
      .toThrow(FGDynamicExpressionError);

    expect(evaluateSafeExpression('({ nested: [1, 2, { ok: true }] })', {}))
      .toEqual({ nested: [1, 2, { ok: true }] });
  });

  it('should allow accessor properties on returned plain objects without invoking them', () => {
    const getter = vi.fn(() => 'computed');
    const model: Record<string, unknown> = { plain: 1 };
    Object.defineProperty(model, 'computed', { get: getter, enumerable: true, configurable: true });

    expect(evaluateSafeExpression('$vm()', { $vm: () => model })).toBe(model);
    expect(evaluateSafeExpression('$vm.nested.items', {
      $vm: { nested: { items: [model] } }
    })).toEqual([model]);
    expect(getter).not.toHaveBeenCalled();
  });

  it('should still reject host objects on data properties next to accessors', () => {
    const getter = vi.fn(() => 'computed');
    const model: Record<string, unknown> = { element: document.createElement('div') };
    Object.defineProperty(model, 'computed', { get: getter, enumerable: true, configurable: true });

    expect(() => evaluateSafeExpression('$vm()', { $vm: () => model })).toThrow(FGDynamicExpressionError);
    expect(getter).not.toHaveBeenCalled();
  });

  it('should bound the depth and size of returned values', () => {
    let deep: Record<string, unknown> = { value: 1 };
    for (let index = 0; index < 33; index++) {
      deep = { child: deep };
    }
    expect(() => evaluateSafeExpression('$vm.deep', { $vm: { deep } })).toThrow(FGDynamicExpressionError);

    expect(() => evaluateSafeExpression('$vm.list', { $vm: { list: new Array(100001).fill(0) } }))
      .toThrow(FGDynamicExpressionError);
    expect(evaluateSafeExpression('$vm.list', { $vm: { list: new Array(100000).fill(0) } }))
      .toHaveLength(100000);
  });

  it('should not let arrow parameters shadow the $vm capability', () => {
    const evil = vi.fn(() => 'called');
    const variables = { $vm: () => ({ items: [evil], fns: [evil] }) };

    expect(() => evaluateSafeExpression('$vm().items.map($vm => $vm())', variables)).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('(($vm) => $vm())($vm().fns.at(0))', variables)).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm => $vm', variables)).toThrow(FGDynamicExpressionError);
    expect(evil).not.toHaveBeenCalled();
  });

  it('should scope allowed methods to the root view model', () => {
    const save = vi.fn();
    const nestedSave = vi.fn();
    const variables = { $vm: () => ({ save, nested: { save: nestedSave } }) };

    expect(evaluateSafeExpression('$vm().save()', variables, { allowedMethods: ['save'] })).toBeUndefined();
    expect(save).toHaveBeenCalledTimes(1);

    expect(() => evaluateSafeExpression('$vm().nested.save()', variables, { allowedMethods: ['save'] }))
      .toThrow(FGDynamicExpressionError);
    expect(nestedSave).not.toHaveBeenCalled();
  });

  it('should support explicit receiver grants for allowed methods', () => {
    const nested = { save: vi.fn() };
    const variables = { $vm: () => ({ nested }) };

    expect(evaluateSafeExpression('$vm().nested.save()', variables, {
      allowedMethods: [{ name: 'save', receiver: 'any' }]
    })).toBeUndefined();
    expect(nested.save).toHaveBeenCalledTimes(1);

    expect(evaluateSafeExpression('$vm().nested.save()', variables, {
      allowedMethods: [{ name: 'save', on: nested }]
    })).toBeUndefined();
    expect(nested.save).toHaveBeenCalledTimes(2);
  });

  it('should block custom coercion hooks passed as arguments', () => {
    const separator = { toString: vi.fn(() => '-') };
    const replacement = { toString: vi.fn(() => 'X') };
    const variables = { $vm: () => ({ items: ['a', 'b'], text: 'abc', separator, replacement }) };

    expect(() => evaluateSafeExpression('$vm().items.join($vm().separator)', variables)).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replace("a", $vm().replacement)', variables)).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.padStart(10, $vm().separator)', variables)).toThrow(FGDynamicExpressionError);
    expect(separator.toString).not.toHaveBeenCalled();
    expect(replacement.toString).not.toHaveBeenCalled();
  });

  it('should block Symbol.toPrimitive hooks during coercion', () => {
    const toPrimitive = vi.fn(() => 'X');
    const item = { [Symbol.toPrimitive]: toPrimitive };
    const variables = { $vm: () => ({ items: [item] }) };

    expect(() => evaluateSafeExpression('$vm().items.join("")', variables)).toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().items.toLocaleString()', variables)).toThrow(FGDynamicExpressionError);
    expect(toPrimitive).not.toHaveBeenCalled();
  });

  it('should not invoke a Symbol.toStringTag getter', () => {
    let called = false;
    const value: Record<string, unknown> = { data: 'ok' };
    Object.defineProperty(value, Symbol.toStringTag, {
      get(): string {
        called = true;
        return 'Plain';
      }
    });

    expect(() => evaluateSafeExpression('$vm().value.data', { $vm: () => ({ value }) }))
      .toThrow(FGDynamicExpressionError);
    expect(called).toBe(false);
  });

  it('should block custom string protocol hooks and RegExp exec', () => {
    let replaceCalled = false;
    let splitCalled = false;
    let matchCalled = false;
    let replaceAccessorCalled = false;
    let execCalled = false;

    const replaceSearch = {
      [Symbol.replace](): string {
        replaceCalled = true;
        return 'leaked';
      }
    };
    const splitSeparator = {
      [Symbol.split](): string[] {
        splitCalled = true;
        return ['leaked'];
      }
    };
    const matchSearch: any = {};
    Object.defineProperty(matchSearch, Symbol.match, {
      get(): boolean {
        matchCalled = true;
        return true;
      }
    });
    const accessorSearch: any = {};
    Object.defineProperty(accessorSearch, Symbol.replace, {
      get(): Function {
        replaceAccessorCalled = true;
        return (): string => 'leaked';
      }
    });
    const customExec = /a/;
    customExec.exec = (): RegExpExecArray | null => {
      execCalled = true;
      return ['a'] as any;
    };
    const variables = {
      $vm: () => ({
        text: 'abc',
        replaceSearch,
        splitSeparator,
        matchSearch,
        accessorSearch,
        customExec,
        comma: /,/
      })
    };

    expect(() => evaluateSafeExpression('$vm().text.replace($vm().replaceSearch, "x")', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replaceAll($vm().replaceSearch, "x")', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replace($vm().accessorSearch, "x")', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.split($vm().splitSeparator)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.includes($vm().matchSearch)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.startsWith($vm().matchSearch)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.endsWith($vm().matchSearch)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replace($vm().customExec, "x")', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.replaceAll($vm().customExec, "x")', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().text.split($vm().customExec)', variables))
      .toThrow(FGDynamicExpressionError);

    expect(replaceCalled).toBe(false);
    expect(splitCalled).toBe(false);
    expect(matchCalled).toBe(false);
    expect(replaceAccessorCalled).toBe(false);
    expect(execCalled).toBe(false);

    // Native RegExp protocol methods still work.
    expect(evaluateSafeExpression('$vm().text.split($vm().comma)', {
      $vm: () => ({ text: 'a,b', comma: /,/ })
    })).toEqual(['a', 'b']);
  });

  it('should block array element accessors before native array methods run', () => {
    let getterCalled = false;
    const list: unknown[] = [1, 2];
    Object.defineProperty(list, '0', {
      get(): number {
        getterCalled = true;
        return 1;
      },
      enumerable: true,
      configurable: true
    });
    const variables = { $vm: () => ({ list }) };
    const expressions = [
      '$vm().list.map(item => item)',
      '$vm().list.filter(item => item)',
      '$vm().list.slice()',
      '$vm().list.concat()',
      '$vm().list.includes(1)',
      '$vm().list.reduce((total, item) => total + item, 0)',
      '$vm().list.flatMap(item => [item])',
      '$vm().list.at(0)'
    ];

    for (const expression of expressions) {
      expect(() => evaluateSafeExpression(expression, variables)).toThrow(FGDynamicExpressionError);
    }
    expect(getterCalled).toBe(false);

    let prototypeGetterCalled = false;
    class PrototypeGetterArray extends Array<number> {}
    Object.defineProperty(PrototypeGetterArray.prototype, '0', {
      get(): number {
        prototypeGetterCalled = true;
        return 1;
      }
    });
    const inherited = new PrototypeGetterArray(1);
    expect(() => evaluateSafeExpression('$vm().list.map(item => item)', {
      $vm: { list: inherited }
    })).toThrow(FGDynamicExpressionError);
    expect(prototypeGetterCalled).toBe(false);

    let nestedGetterCalled = false;
    const nested: unknown[] = [1];
    Object.defineProperty(nested, '0', {
      get(): number {
        nestedGetterCalled = true;
        return 1;
      },
      enumerable: true,
      configurable: true
    });
    const nestedVariables = {
      $vm: () => ({ outer: [nested], flatMapSource: [1, 2], nested })
    };
    expect(() => evaluateSafeExpression('$vm().outer.flat()', nestedVariables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression('$vm().flatMapSource.flatMap(() => $vm().nested)', nestedVariables))
      .toThrow(FGDynamicExpressionError);
    expect(nestedGetterCalled).toBe(false);
  });

  it('should bound intermediate array growth in concat, flatMap and spread arrays', () => {
    const items = new Array(30).fill(1);
    expect(() => evaluateSafeExpression('$vm().items.reduce((acc) => acc.concat(acc), [1])', {
      $vm: () => ({ items })
    })).toThrow(FGDynamicExpressionError);

    const values = new Array(10).fill(1);
    const big = new Array(20000).fill(0);
    const variables = { $vm: () => ({ values, big }) };

    expect(() => evaluateSafeExpression('$vm().values.flatMap(() => $vm().big)', variables))
      .toThrow(FGDynamicExpressionError);
    expect(() => evaluateSafeExpression(
      '[...$vm().big, ...$vm().big, ...$vm().big, ...$vm().big, ...$vm().big, ...$vm().big]',
      variables
    )).toThrow(FGDynamicExpressionError);

    // Bounded flatMap/concat/slice calls still work.
    expect(evaluateSafeExpression('$vm().values.flatMap(item => [item, item])', variables))
      .toHaveLength(20);
    expect(evaluateSafeExpression('$vm().values.slice(0, 2).concat([3])', variables))
      .toHaveLength(3);
  });
});
