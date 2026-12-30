import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, Type, forwardRef, output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { AbstractControl, ControlValueAccessor, FormControl, FormGroup, NG_VALIDATORS, NG_VALUE_ACCESSOR, ReactiveFormsModule } from '@angular/forms';
import { FGDynamicComponent, FGDynamicService, IFGDynamicItem } from './fg-dynamic.component';
import { setModelPropertyValue } from './model-access';
import { parsePath } from './model-path';
import { isUnsafeRegex, maxPatternInputLength } from './pattern-safety';

@Component({
  selector: 'test-simple',
  standalone: true,
  template: '<div>simple</div>'
})
class TestSimpleComponent {}

@Component({
  selector: 'test-with-inputs',
  standalone: true,
  template: '<div>{{ value }}-{{ count }}</div>'
})
class TestWithInputsComponent {
  @Input() value: string = '';
  @Input() count: number = 0;
}

@Component({
  selector: 'test-with-outputs',
  standalone: true,
  template: '<button (click)="click()">click</button>'
})
class TestWithOutputsComponent {
  @Output() clicked = new EventEmitter<string>();
  click() {
    this.clicked.emit('hello');
  }
}

@Component({
  selector: 'test-with-ngcontent',
  standalone: true,
  template: '<div><ng-content></ng-content></div>'
})
class TestWithNgContentComponent {}

@Component({
  selector: 'test-alternate',
  standalone: true,
  template: '<div>alternate</div>'
})
class TestAlternateComponent {}

let statefulConstructions = 0;

@Component({
  selector: 'test-stateful',
  standalone: true,
  template: '<div>stateful</div>'
})
class TestStatefulComponent {
  constructor() {
    statefulConstructions++;
  }
}

@Component({
  selector: 'test-signal-output',
  standalone: true,
  template: '<button (click)="click()">signal-click</button>'
})
class TestSignalOutputComponent {
  readonly clicked = output<string>();

  click(): void {
    this.clicked.emit('signal-hello');
  }
}

@Component({
  selector: 'test-void-output',
  standalone: true,
  template: '<button (click)="click()">void-click</button>'
})
class TestVoidOutputComponent {
  @Output() done = new EventEmitter<void>();

  click(): void {
    this.done.emit();
  }
}

@Component({
  selector: 'test-dom-output',
  standalone: true,
  template: '<button (click)="click($event)">dom-click</button>'
})
class TestDomOutputComponent {
  @Output() clicked = new EventEmitter<Event>();

  click(event: Event): void {
    this.clicked.emit(event);
  }
}

@Component({
  selector: 'test-cva',
  standalone: true,
  template: '<input [value]="value" (input)="handleInput($event)" />',
  providers: [{
    provide: NG_VALUE_ACCESSOR,
    useExisting: forwardRef(() => TestCvaComponent),
    multi: true
  }]
})
class TestCvaComponent implements ControlValueAccessor {
  value = '';
  private _onChange: (value: string) => void = () => {};
  private _onTouched: () => void = () => {};

  writeValue(value: unknown): void {
    this.value = value == null ? '' : String(value);
  }

  registerOnChange(fn: (value: string) => void): void {
    this._onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this._onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    // No-op for the test value accessor.
  }

  handleInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.value = value;
    this._onChange(value);
    this._onTouched();
  }
}

@Component({
  selector: 'test-onpush-host',
  standalone: true,
  imports: [FGDynamicComponent, ReactiveFormsModule],
  template: `
    <fg-dynamic
      [configuration]="configuration"
      [viewModel]="viewModel"
      [formGroup]="formGroup"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush
})
class TestOnPushHostComponent {
  configuration: IFGDynamicItem = {
    type: TestSimpleComponent,
    attributes: { name: 'name' }
  };
  viewModel = { name: 'host' };
  formGroup = new FormGroup({ name: new FormControl('host') });
}

class TestMarker {
  constructor(public readonly label: string) {}
}

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let index = 0; index < 3; index++) {
    fixture.detectChanges();
    await fixture.whenStable();
  }
  fixture.detectChanges();
}

describe('FGDynamicService', () => {
  beforeEach(() => {
    FGDynamicService.clearRegistry();
  });

  it('should register and get component', () => {
    FGDynamicService.registerComponent('TestComp', TestSimpleComponent);
    expect(FGDynamicService.getComponent('TestComp')).toBe(TestSimpleComponent);
  });

  it('should not register if name or type is falsy', () => {
    FGDynamicService.registerComponent('', TestSimpleComponent);
    FGDynamicService.registerComponent('Test', null as any);
    expect(FGDynamicService.getComponent('')).toBeUndefined();
    expect(FGDynamicService.getComponent('Test')).toBeUndefined();
  });

  it('should overwrite existing registration', () => {
    FGDynamicService.registerComponent('Test', TestSimpleComponent);
    FGDynamicService.registerComponent('Test', TestWithInputsComponent);
    expect(FGDynamicService.getComponent('Test')).toBe(TestWithInputsComponent);
  });
});

describe('FGDynamicComponent', () => {
  let fixture: ComponentFixture<FGDynamicComponent>;
  let component: FGDynamicComponent;

  beforeEach(async () => {
    FGDynamicService.clearRegistry();
    await TestBed.configureTestingModule({
      imports: [FGDynamicComponent, ReactiveFormsModule]
    }).compileComponents();

    fixture = TestBed.createComponent(FGDynamicComponent);
    component = fixture.componentInstance;
  });

  it('should create', () => {
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent } as IFGDynamicItem);
    fixture.detectChanges();
    expect(component).toBeTruthy();
  });

  it('should create component from direct type', async () => {
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement;
    expect(el.textContent).toContain('simple');
  });

  it('should create component from registered name', async () => {
    FGDynamicService.registerComponent('Simple', TestSimpleComponent);
    fixture.componentRef.setInput('configuration', { type: 'Simple' } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('simple');
  });

  it('should handle Promise type', async () => {
    fixture.componentRef.setInput('typePolicy', { allowFunctionTypes: true });
    fixture.componentRef.setInput('configuration', { type: Promise.resolve(TestSimpleComponent) } as IFGDynamicItem);
    fixture.detectChanges();
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('simple');
  });

  it('should handle loader function returning Promise', async () => {
    fixture.componentRef.setInput('typePolicy', { allowFunctionTypes: true });
    fixture.componentRef.setInput('configuration', { type: () => Promise.resolve(TestSimpleComponent) } as IFGDynamicItem);
    fixture.detectChanges();
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('simple');
  });

  it('should set inputs', async () => {
    fixture.componentRef.setInput('configuration', { type: TestWithInputsComponent, inputs: { value: 'test', count: 5 } } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('test-5');
  });

  it('should set inputs with expression evaluation', async () => {
    fixture.componentRef.setInput('viewModel', { name: 'hello' });
    fixture.componentRef.setInput('configuration', { type: TestWithInputsComponent, inputs: { value: '$vm().name' } } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 30));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('hello-0');
  });

  it('should set attributes', async () => {
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent, attributes: { id: 'test-id', 'data-test': 'value' } } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const host = fixture.nativeElement.querySelector('test-simple') || fixture.nativeElement.firstElementChild;
    expect(host).toBeTruthy();
    expect(host.getAttribute('id')).toBe('test-id');
    expect(host.getAttribute('data-test')).toBe('value');
  });

  it('should remove attributes when value is null', async () => {
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent, attributes: { id: 'test' } } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent, attributes: { id: null } } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    
    const host = fixture.nativeElement.querySelector('test-simple') || fixture.nativeElement.firstElementChild;
    expect(host).toBeTruthy();
    expect(host.getAttribute('id')).toBeNull();
  });

  it('should handle outputs', async () => {
    const host: any = {};
    fixture.componentRef.setInput('configuration', { 
      type: TestWithOutputsComponent, 
      outputs: { clicked: function(e: any){ this.received = e; } } 
    } as IFGDynamicItem);
    fixture.componentRef.setInput('viewModel', host);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    
    const button = fixture.nativeElement.querySelector('button');
    if (button) {
      button.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(host.received).toBe('hello');
    }
  });

  it('should handle nested items', async () => {
    fixture.componentRef.setInput('configuration', { 
      type: TestWithNgContentComponent,
      items: [
        { type: TestSimpleComponent }
      ]
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('simple');
  });

  it('should work with formGroup and form control', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'test' });
    fixture.componentRef.setInput('configuration', { 
      type: TestSimpleComponent, 
      attributes: { name: 'name' } 
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    
    expect(formGroup.get('name')).toBeTruthy();
  });

  it('should handle disabled attribute', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'test' });
    fixture.componentRef.setInput('configuration', { 
      type: TestSimpleComponent, 
      attributes: { name: 'name', disabled: true } 
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    
    const control = formGroup.get('name');
    expect(control?.disabled).toBe(true);
  });

  it('should re-enable when disabled removed', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'test' });
    fixture.componentRef.setInput('configuration', { 
      type: TestSimpleComponent, 
      attributes: { name: 'name', disabled: true } 
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    
    fixture.componentRef.setInput('configuration', { 
      type: TestSimpleComponent, 
      attributes: { name: 'name', disabled: null } 
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    
    const control = formGroup.get('name');
    expect(control?.disabled).toBe(false);
  });

  it('should handle validators', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: '' });
    fixture.componentRef.setInput('configuration', { 
      type: TestSimpleComponent, 
      attributes: { name: 'name', required: true } 
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    
    const control = formGroup.get('name');
    expect(control?.hasError('required')).toBe(true);
  });

  it('should cleanup on destroy', () => {
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent } as IFGDynamicItem);
    fixture.detectChanges();
    expect(() => fixture.destroy()).not.toThrow();
  });

  it('should handle modelSignal updates', async () => {
    fixture.componentRef.setInput('viewModel', { count: 1 });
    fixture.componentRef.setInput('configuration', { type: TestWithInputsComponent, inputs: { count: '$vm().count' } } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 10));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('-1');
  });

  it('should not resolve inherited registry keys', () => {
    expect(FGDynamicService.getComponent('constructor')).toBeUndefined();
    expect(FGDynamicService.getComponent('__proto__')).toBeUndefined();
    expect(FGDynamicService.getComponent('toString')).toBeUndefined();
    expect(FGDynamicService.getComponent('hasOwnProperty')).toBeUndefined();
  });

  it('should resolve component types from a scoped registry', async () => {
    const scoped = FGDynamicService.createRegistry();
    scoped.register('ScopedSimple', TestSimpleComponent);

    fixture.componentRef.setInput('registry', scoped);
    fixture.componentRef.setInput('configuration', { type: 'ScopedSimple' } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('simple');
    expect(FGDynamicService.getComponent('ScopedSimple')).toBeUndefined();
  });

  it('should ignore event handler, standalone style and namespaced attributes', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: {
        onclick: 'alert(1)',
        onerror: 'alert(1)',
        style: 'color: red',
        srcdoc: '<script>alert(1)</script>',
        formaction: 'javascript:alert(1)',
        'xml:lang': 'en',
        'data-safe': 'ok',
        'aria-label': 'safe'
      }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple') || fixture.nativeElement.firstElementChild;
    expect(host).toBeTruthy();
    expect(host.getAttribute('onclick')).toBeNull();
    expect(host.getAttribute('onerror')).toBeNull();
    expect(host.getAttribute('style')).toBeNull();
    expect(host.getAttribute('srcdoc')).toBeNull();
    expect(host.getAttribute('formaction')).toBeNull();
    expect(host.getAttribute('xml:lang')).toBeNull();
    expect(host.getAttribute('data-safe')).toBe('ok');
    expect(host.getAttribute('aria-label')).toBe('safe');
  });

  it('should enforce attribute strict mode', async () => {
    fixture.componentRef.setInput('attributePolicy', { strict: true });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: {
        id: 'tenant-id',
        class: 'app-modal-overlay',
        href: 'https://example.com',
        name: 'field-name',
        'data-safe': 'ok'
      }
    } as IFGDynamicItem);
    await settle(fixture);

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple') || fixture.nativeElement.firstElementChild;
    expect(host).toBeTruthy();
    expect(host.getAttribute('id')).toBeNull();
    expect(host.getAttribute('class')).toBeNull();
    expect(host.getAttribute('href')).toBeNull();
    expect(host.getAttribute('data-safe')).toBe('ok');
    // `name` remains available because it also drives form control wiring.
    expect(host.getAttribute('name')).toBe('field-name');
  });

  it('should block unsafe URL schemes in href/src attributes', async () => {
    fixture.componentRef.setInput('viewModel', { url: 'javascript:alert(1)' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { href: '$vm().url', src: 'java\nscript:alert(1)' }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple') || fixture.nativeElement.firstElementChild;
    expect(host.getAttribute('href')).toBeNull();
    expect(host.getAttribute('src')).toBeNull();
  });

  it('should block cross-origin and protocol-relative URLs by default', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { href: 'https://example.com/docs', src: '//cdn.example.com/icon.svg' }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple') || fixture.nativeElement.firstElementChild;
    expect(host.getAttribute('href')).toBeNull();
    expect(host.getAttribute('src')).toBeNull();
  });

  it('should block backslash-prefixed protocol-relative URLs by default', async () => {
    const variants = [
      '\\\\evil.example/x',
      '\\/evil.example/y',
      '/\\evil.example/z',
      '\\\\\\evil.example/w',
      '/\\/evil.example/v',
      '\\\\/evil.example/u',
      '\\//evil.example/t'
    ];

    for (const variant of variants) {
      fixture.componentRef.setInput('configuration', {
        type: TestSimpleComponent,
        attributes: {
          href: variant,
          src: variant
        }
      } as IFGDynamicItem);
      await settle(fixture);

      const host: HTMLElement = fixture.nativeElement.querySelector('test-simple');
      expect(host).not.toBeNull();
      expect(host.getAttribute('href')).toBeNull();
      expect(host.getAttribute('src')).toBeNull();
    }
  });

  it('should allow relative and same-origin URLs without opting in', async () => {
    const sameOrigin = new URL('/docs', document.baseURI).href;

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { href: sameOrigin, src: '/assets/icon.svg' }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple') || fixture.nativeElement.firstElementChild;
    expect(host.getAttribute('href')).toBe(sameOrigin);
    expect(host.getAttribute('src')).toBe('/assets/icon.svg');
  });

  it('should allow external URLs when the attribute policy opts in', async () => {
    fixture.componentRef.setInput('attributePolicy', { allowExternalUrls: true });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { href: 'https://example.com/docs', src: '//cdn.example.com/icon.svg' }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple') || fixture.nativeElement.firstElementChild;
    expect(host.getAttribute('href')).toBe('https://example.com/docs');
    expect(host.getAttribute('src')).toBe('//cdn.example.com/icon.svg');
  });

  it('should not allow prototype pollution through attribute paths', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'test' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: '__proto__.polluted' }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(({} as any).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
    expect(formGroup.get('__proto__.polluted')).toBeNull();

    setModelPropertyValue({}, '__proto__.polluted', 'xss');
    setModelPropertyValue({}, 'constructor.prototype.polluted', 'xss');
    expect(({} as any).polluted).toBeUndefined();
  });

  it('should not execute JavaScript from output expressions', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((): Promise<Response> => Promise.reject(new Error('fetch must not be called')));

    try {
      fixture.componentRef.setInput('viewModel', {});
      fixture.componentRef.setInput('configuration', {
        type: TestWithOutputsComponent,
        outputs: {
          clicked: "fetch('https://evil.example/'), $vm",
          other: "globalThis.__fgPolluted = true, $vm"
        }
      } as IFGDynamicItem);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const button: HTMLButtonElement | null = fixture.nativeElement.querySelector('button');
      expect(button).toBeTruthy();
      button!.click();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect((globalThis as any).__fgPolluted).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('should not let output expressions escape through DOM event objects', async () => {
    fixture.componentRef.setInput('viewModel', {});
    fixture.componentRef.setInput('configuration', {
      type: TestDomOutputComponent,
      outputs: {
        clicked: '$event.target.ownerDocument.createElement("img")'
      }
    } as IFGDynamicItem);
    await settle(fixture);

    const createElement = vi.spyOn(document, 'createElement');
    try {
      const callsBefore = createElement.mock.calls.length;
      const button: HTMLButtonElement | null = fixture.nativeElement.querySelector('button');
      expect(button).toBeTruthy();
      button!.click();
      await settle(fixture);

      expect(createElement.mock.calls.length).toBe(callsBefore);
    } finally {
      createElement.mockRestore();
    }
  });

  it('should block custom view-model methods by default', async () => {
    const save = vi.fn();
    fixture.componentRef.setInput('viewModel', { save });
    fixture.componentRef.setInput('configuration', {
      type: TestWithOutputsComponent,
      outputs: { clicked: '$vm().save($event)' }
    } as IFGDynamicItem);
    await settle(fixture);

    const button: HTMLButtonElement | null = fixture.nativeElement.querySelector('button');
    button!.click();
    await settle(fixture);

    expect(save).not.toHaveBeenCalled();
  });

  it('should not expose $vm.set/$vm.update by default', () => {
    fixture.componentRef.setInput('viewModel', { count: 1 });

    (component as any).evaluateExpression('$vm.set({ count: 2 })', { count: 1 });
    (component as any).evaluateExpression('$vm.update(current => ({ ...current, count: 3 }))', { count: 1 });

    expect((component.viewModel() as any).count).toBe(1);
  });

  it('should evaluate the allowlisted expression subset', async () => {
    fixture.componentRef.setInput('viewModel', { flag: true, nested: { label: 'ok' }, items: [1, 2] });
    fixture.componentRef.setInput('configuration', {
      type: TestWithInputsComponent,
      inputs: {
        value: "$vm().flag ? $vm().nested?.label : 'no'",
        count: "$vm().missing ?? 7"
      }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('ok-7');
  });

  it('should evaluate expression-bodied arrows against the view model', async () => {
    fixture.componentRef.setInput('viewModel', { items: [1, 2] });
    fixture.componentRef.setInput('configuration', {
      type: TestWithInputsComponent,
      inputs: { value: "$vm().items.map(item => item * 2).join(',')" }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('2,4');
  });

  it('should ignore potentially catastrophic pattern validators', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: '' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', pattern: '(a+)+$' }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const control = formGroup.get('name') as AbstractControl;
    expect(control).toBeTruthy();
    control.setValue('a'.repeat(2000) + '!');
    expect(control.hasError('pattern')).toBe(false);
  });

  it('should apply safe pattern validators', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: '' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', pattern: '^\\d+$' }
    } as IFGDynamicItem);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const control = formGroup.get('name') as AbstractControl;
    expect(control).toBeTruthy();
    control.setValue('abc');
    expect(control.hasError('pattern')).toBe(true);
  });

  it('should support dotted form control names through nested groups', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { data: { firstName: 'Jhon' } });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'data.firstName' }
    } as IFGDynamicItem);
    await settle(fixture);

    const nested = formGroup.get('data');
    expect(nested).toBeInstanceOf(FormGroup);
    const control = formGroup.get('data.firstName') as unknown as FormControl;
    expect(control).toBeInstanceOf(FormControl);
    expect(control.value).toBe('Jhon');

    control.setValue('Jane');
    await settle(fixture);
    expect((component.viewModel() as any).data.firstName).toBe('Jane');

    fixture.destroy();
    expect(formGroup.get('data.firstName')).toBeNull();
    expect(formGroup.get('data')).toBeNull();
  });

  it('should support quoted form control segments containing dots', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { a: { 'b.c': 'initial' } });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: "a['b.c']" }
    } as IFGDynamicItem);
    await settle(fixture);

    const group = formGroup.controls['a'];
    expect(group).toBeInstanceOf(FormGroup);
    const control = (group as FormGroup).controls['b.c'];
    expect(control).toBeInstanceOf(FormControl);
    expect(control.value).toBe('initial');

    control.setValue('updated');
    await settle(fixture);
    expect((component.viewModel() as any).a['b.c']).toBe('updated');

    fixture.destroy();
    expect(formGroup.controls['a']).toBeUndefined();
  });

  it('should reuse and preserve a pre-existing dotted bracket control', async () => {
    const existing = new FormControl('pre-existing');
    const nested = new FormGroup({ 'b.c': existing });
    const formGroup = new FormGroup({ a: nested });

    fixture.componentRef.setInput('formControlPolicy', { allowExistingControls: true });
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { a: { 'b.c': 'pre-existing' } });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: "a['b.c']" }
    } as IFGDynamicItem);
    await settle(fixture);

    expect((formGroup.controls['a'] as FormGroup).controls['b.c']).toBe(existing);
    existing.setValue('changed');
    await settle(fixture);
    expect((component.viewModel() as any).a['b.c']).toBe('changed');

    fixture.destroy();
    expect(formGroup.controls['a']).toBe(nested);
    expect(nested.controls['b.c']).toBe(existing);
  });

  it('should not remove a pre-existing dotted control on cleanup', async () => {
    const firstName = new FormControl('pre-existing');
    const data = new FormGroup({ firstName });
    const formGroup = new FormGroup({ data });

    fixture.componentRef.setInput('formControlPolicy', { allowExistingControls: true });
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { data: { firstName: 'pre-existing' } });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'data.firstName' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(formGroup.get('data.firstName')).toBe(firstName);
    fixture.destroy();
    expect(formGroup.get('data.firstName')).toBe(firstName);
    expect(firstName.value).toBe('pre-existing');
  });

  it('should subscribe to valueChanges on reused controls', async () => {
    const existing = new FormControl('initial');
    const formGroup = new FormGroup({ name: existing });

    fixture.componentRef.setInput('formControlPolicy', { allowExistingControls: true });
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'initial' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);

    existing.setValue('updated');
    await settle(fixture);

    expect(formGroup.get('name')).toBe(existing);
    expect((component.viewModel() as any).name).toBe('updated');
  });

  it('should restore the disabled state of a reused control', async () => {
    const existing = new FormControl({ value: 'pre', disabled: true });
    const formGroup = new FormGroup({ name: existing });

    fixture.componentRef.setInput('formControlPolicy', { allowExistingControls: true });
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'pre' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', disabled: false }
    } as IFGDynamicItem);
    await settle(fixture);
    expect(existing.disabled).toBe(false);

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect(existing.disabled).toBe(true);
  });

  it('should not reuse pre-existing controls by default', async () => {
    const existing = new FormControl('initial');
    const formGroup = new FormGroup({ name: existing });

    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'initial' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);

    existing.setValue('changed-outside');
    await settle(fixture);

    expect(formGroup.get('name')).toBe(existing);
    expect((component.viewModel() as any).name).toBe('initial');
  });

  it('should not recreate the component when a pre-existing control is rejected', async () => {
    statefulConstructions = 0;
    const formGroup = new FormGroup({ name: new FormControl('initial') });

    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'initial' });
    fixture.componentRef.setInput('configuration', {
      type: TestStatefulComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect(statefulConstructions).toBe(1);

    fixture.componentRef.setInput('viewModel', { name: 'initial', other: 1 });
    await settle(fixture);
    expect(statefulConstructions).toBe(1);
  });

  it('should retry rejected wiring when allowExistingControls is enabled', async () => {
    const existing = new FormControl('initial');
    const formGroup = new FormGroup({ name: existing });

    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'initial' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((component.viewModel() as any).name).toBe('initial');

    fixture.componentRef.setInput('formControlPolicy', { allowExistingControls: true });
    await settle(fixture);

    existing.setValue('changed-outside');
    await settle(fixture);
    expect((component.viewModel() as any).name).toBe('changed-outside');
  });

  it('should retry rejected wiring once the conflicting control is removed', async () => {
    statefulConstructions = 0;
    const formGroup = new FormGroup({ name: new FormControl('host') });

    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'host' });
    fixture.componentRef.setInput('configuration', {
      type: TestStatefulComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((formGroup.get('name') as FormControl).value).toBe('host');
    expect(statefulConstructions).toBe(1);

    // Unchanged blocker: no recreate loop.
    fixture.componentRef.setInput('viewModel', { name: 'host', other: 1 });
    await settle(fixture);
    expect(statefulConstructions).toBe(1);

    formGroup.removeControl('name');
    fixture.componentRef.setInput('viewModel', { name: 'host', other: 2 });
    await settle(fixture);

    const control = formGroup.get('name');
    expect(control).toBeInstanceOf(FormControl);
    expect((control as FormControl).value).toBe('host');
  });

  it('should retry rejected wiring after blocker removal without an input change', async () => {
    statefulConstructions = 0;
    const formGroup = new FormGroup({ name: new FormControl('host') });

    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'host' });
    fixture.componentRef.setInput('configuration', {
      type: TestStatefulComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect(statefulConstructions).toBe(1);

    formGroup.removeControl('name');
    await settle(fixture);

    const control = formGroup.get('name');
    expect(control).toBeInstanceOf(FormControl);
    expect((control as FormControl).value).toBe('host');
    expect(statefulConstructions).toBe(2);
  });

  it('should retry rejected dotted wiring once the conflicting control is removed', async () => {
    const formGroup = new FormGroup({ data: new FormControl('flat') });

    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { data: { firstName: 'Ada' } });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'data.firstName' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((formGroup.get('data') as FormControl).value).toBe('flat');
    expect(formGroup.get('data.firstName')).toBeNull();

    formGroup.removeControl('data');
    fixture.componentRef.setInput('viewModel', { data: { firstName: 'Ada' }, other: 1 });
    await settle(fixture);

    expect(formGroup.get('data.firstName')).toBeInstanceOf(FormControl);
    expect(formGroup.get('data.firstName')?.value).toBe('Ada');
  });

  it('should ignore an unresolved event expression as a control name', async () => {
    const formGroup = new FormGroup({});

    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', {});
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: '$event.field' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(formGroup.get('$event')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('simple');
  });

  it('should enforce allowedControlNames', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('formControlPolicy', { allowedControlNames: ['allowed'] });
    fixture.componentRef.setInput('viewModel', { secret: 'value' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'secret' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(formGroup.get('secret')).toBeNull();
  });

  it('should rewire the form control when its name changes', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { first: 'one', second: 'two' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'first' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect(formGroup.get('first')).toBeInstanceOf(FormControl);

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'second' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(formGroup.get('first')).toBeNull();
    expect((formGroup.get('second') as unknown as FormControl).value).toBe('two');
  });

  it('should rewire the form control when the form group changes', async () => {
    const firstGroup = new FormGroup({});
    const secondGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', firstGroup);
    fixture.componentRef.setInput('viewModel', { name: 'value' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect(firstGroup.get('name')).toBeInstanceOf(FormControl);

    fixture.componentRef.setInput('formGroup', secondGroup);
    await settle(fixture);

    expect(firstGroup.get('name')).toBeNull();
    expect(secondGroup.get('name')).toBeInstanceOf(FormControl);
  });

  it('should wire the form control when form inputs become available later', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);

    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'later' });
    await settle(fixture);

    const control = formGroup.get('name') as unknown as FormControl;
    expect(control).toBeInstanceOf(FormControl);
    expect(control.value).toBe('later');
  });

  it('should synchronize a ControlValueAccessor with the form control', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'initial' });
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);

    const control = formGroup.get('name') as unknown as FormControl;
    expect(control).toBeInstanceOf(FormControl);
    expect(control.value).toBe('initial');

    const input: HTMLInputElement | null = fixture.nativeElement.querySelector('test-cva input');
    expect(input).toBeTruthy();
    expect(input!.value).toBe('initial');

    const cva = fixture.debugElement.query(By.directive(TestCvaComponent)).componentInstance as TestCvaComponent;

    input!.value = 'typed';
    input!.dispatchEvent(new Event('input'));
    await settle(fixture);

    expect(control.value).toBe('typed');
    expect(cva.value).toBe('typed');
    expect((component.viewModel() as any).name).toBe('typed');

    control.setValue('programmatic');
    await settle(fixture);
    expect(cva.value).toBe('programmatic');
    expect((component.viewModel() as any).name).toBe('programmatic');
  });

  it('should synchronize stored null and undefined into the form control', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'first' });
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);

    const control = formGroup.get('name') as unknown as FormControl;
    expect(control.value).toBe('first');

    // A missing path must not clear the control.
    fixture.componentRef.setInput('viewModel', {});
    await settle(fixture);
    expect(control.value).toBe('first');

    fixture.componentRef.setInput('viewModel', { name: null });
    await settle(fixture);
    expect(control.value).toBeNull();

    fixture.componentRef.setInput('viewModel', { name: undefined });
    await settle(fixture);
    expect(control.value).toBeUndefined();
  });

  it('should preserve functions and non-plain objects when updating the view model', async () => {
    const handler = vi.fn();
    const marker = new TestMarker('keep');
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', {
      name: 'before',
      handler,
      marker,
      nested: { keep: true }
    });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);

    (formGroup.get('name') as unknown as FormControl).setValue('after');
    await settle(fixture);

    const updated = component.viewModel() as any;
    expect(updated.name).toBe('after');
    expect(updated.handler).toBe(handler);
    expect(updated.marker).toBe(marker);
    expect(updated.nested.keep).toBe(true);
  });

  it('should clear the rendered component when the type is removed', async () => {
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('simple');

    fixture.componentRef.setInput('configuration', {} as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).not.toContain('simple');
  });

  it('should clear the rendered component when the registry name is unknown', async () => {
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('simple');

    fixture.componentRef.setInput('configuration', { type: 'MissingComponent' } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).not.toContain('simple');
  });

  it('should clear the rendered component when a loader throws', async () => {
    fixture.componentRef.setInput('typePolicy', { allowFunctionTypes: true });
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('simple');

    fixture.componentRef.setInput('configuration', {
      type: () => {
        throw new Error('loader failed');
      }
    } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).not.toContain('simple');
  });

  it('should ignore a late async resolution for a superseded configuration', async () => {
    fixture.componentRef.setInput('typePolicy', { allowFunctionTypes: true });
    let resolveLate!: (value: typeof TestAlternateComponent) => void;
    const late = new Promise<typeof TestAlternateComponent>((resolve) => {
      resolveLate = resolve;
    });

    fixture.componentRef.setInput('configuration', { type: late } as IFGDynamicItem);
    fixture.detectChanges();

    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('simple');

    resolveLate(TestAlternateComponent);
    await settle(fixture);

    expect(fixture.nativeElement.textContent).toContain('simple');
    expect(fixture.nativeElement.textContent).not.toContain('alternate');
  });

  it('should reject function and promise types by default', async () => {
    fixture.componentRef.setInput('configuration', { type: Promise.resolve(TestSimpleComponent) } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).not.toContain('simple');

    fixture.componentRef.setInput('configuration', { type: () => Promise.resolve(TestSimpleComponent) } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).not.toContain('simple');
  });

  it('should require a scoped registry when configured', async () => {
    FGDynamicService.registerComponent('GlobalSimple', TestSimpleComponent);
    fixture.componentRef.setInput('typePolicy', { requireScopedRegistry: true });
    fixture.componentRef.setInput('configuration', { type: 'GlobalSimple' } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).not.toContain('simple');

    const scoped = FGDynamicService.createRegistry();
    scoped.register('GlobalSimple', TestSimpleComponent);
    fixture.componentRef.setInput('registry', scoped);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('simple');
  });

  it('should allow direct component types with requireScopedRegistry', async () => {
    fixture.componentRef.setInput('typePolicy', { requireScopedRegistry: true });
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent } as IFGDynamicItem);
    await settle(fixture);

    expect(fixture.nativeElement.textContent).toContain('simple');
  });

  it('should support signal outputs created with output()', async () => {
    const viewModel: any = {};
    fixture.componentRef.setInput('viewModel', viewModel);
    fixture.componentRef.setInput('configuration', {
      type: TestSignalOutputComponent,
      outputs: {
        clicked: function (event: unknown): void {
          this.received = event;
        }
      }
    } as IFGDynamicItem);
    await settle(fixture);

    const button: HTMLButtonElement | null = fixture.nativeElement.querySelector('button');
    expect(button).toBeTruthy();
    button!.click();
    await settle(fixture);

    expect(viewModel.received).toBe('signal-hello');
  });

  it('should evaluate output expressions for nullish/void event payloads', async () => {
    const done = vi.fn();
    fixture.componentRef.setInput('expressionPolicy', { allowedMethods: ['done'] });
    fixture.componentRef.setInput('viewModel', { done });
    fixture.componentRef.setInput('configuration', {
      type: TestVoidOutputComponent,
      outputs: { done: '$vm().done($event)' }
    } as IFGDynamicItem);
    await settle(fixture);

    const button: HTMLButtonElement | null = fixture.nativeElement.querySelector('button');
    expect(button).toBeTruthy();
    button!.click();
    await settle(fixture);

    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(undefined);
  });

  it('should not grant a nested method through a string allowlist entry', async () => {
    const nestedDone = vi.fn();
    fixture.componentRef.setInput('expressionPolicy', { allowedMethods: ['done'] });
    fixture.componentRef.setInput('viewModel', { nested: { done: nestedDone } });
    fixture.componentRef.setInput('configuration', {
      type: TestVoidOutputComponent,
      outputs: { done: '$vm().nested.done($event)' }
    } as IFGDynamicItem);
    await settle(fixture);

    const button: HTMLButtonElement | null = fixture.nativeElement.querySelector('button');
    expect(button).toBeTruthy();
    button!.click();
    await settle(fixture);

    expect(nestedDone).not.toHaveBeenCalled();
  });

  it('should honor explicit receiver grants in the expression policy', async () => {
    const nestedDone = vi.fn();
    fixture.componentRef.setInput('expressionPolicy', {
      allowedMethods: [{ name: 'done', receiver: 'any' }]
    });
    fixture.componentRef.setInput('viewModel', { nested: { done: nestedDone } });
    fixture.componentRef.setInput('configuration', {
      type: TestVoidOutputComponent,
      outputs: { done: '$vm().nested.done($event)' }
    } as IFGDynamicItem);
    await settle(fixture);

    const button: HTMLButtonElement | null = fixture.nativeElement.querySelector('button');
    expect(button).toBeTruthy();
    button!.click();
    await settle(fixture);

    expect(nestedDone).toHaveBeenCalledTimes(1);
  });

  it('should treat boolean attributes as presence/absence', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { hidden: false, required: false, checked: false }
    } as IFGDynamicItem);
    await settle(fixture);

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple');
    expect(host).toBeTruthy();
    expect(host.hasAttribute('hidden')).toBe(false);
    expect(host.hasAttribute('required')).toBe(false);
    expect(host.hasAttribute('checked')).toBe(false);

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { hidden: true, required: true, checked: true }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(host.hasAttribute('hidden')).toBe(true);
    expect(host.hasAttribute('required')).toBe(true);
    expect(host.hasAttribute('checked')).toBe(true);
  });

  it('should reject non-primitive boolean attributes and remove stale ones', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { hidden: true }
    } as IFGDynamicItem);
    await settle(fixture);

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple');
    expect(host.hasAttribute('hidden')).toBe(true);

    for (const value of [{}, [], (): string => 'leaked', Symbol('x')]) {
      fixture.componentRef.setInput('configuration', {
        type: TestSimpleComponent,
        attributes: { hidden: value }
      } as IFGDynamicItem);
      await settle(fixture);
      expect(host.hasAttribute('hidden')).toBe(false);
    }

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { disabled: [] }
    } as IFGDynamicItem);
    await settle(fixture);
    expect(host.hasAttribute('disabled')).toBe(false);
  });

  it('should evaluate boolean attributes from the view model', async () => {
    fixture.componentRef.setInput('viewModel', { hidden: false });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { hidden: '$vm().hidden' }
    } as IFGDynamicItem);
    await settle(fixture);

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple');
    expect(host.hasAttribute('hidden')).toBe(false);

    fixture.componentRef.setInput('viewModel', { hidden: true });
    await settle(fixture);
    expect(host.hasAttribute('hidden')).toBe(true);
  });

  it('should remove attributes whose keys are deleted from the configuration', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { id: 'test-id', title: 'title', 'data-extra': 'extra' }
    } as IFGDynamicItem);
    await settle(fixture);

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple');
    expect(host.getAttribute('id')).toBe('test-id');
    expect(host.getAttribute('title')).toBe('title');
    expect(host.getAttribute('data-extra')).toBe('extra');

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { id: 'test-id' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(host.getAttribute('id')).toBe('test-id');
    expect(host.getAttribute('title')).toBeNull();
    expect(host.getAttribute('data-extra')).toBeNull();

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent
    } as IFGDynamicItem);
    await settle(fixture);
    expect(host.getAttribute('id')).toBeNull();
  });

  it('should remove an attribute when its expression becomes unresolved', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { title: 'title' }
    } as IFGDynamicItem);
    await settle(fixture);

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple');
    expect(host.getAttribute('title')).toBe('title');

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { title: '$event.title' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(host.getAttribute('title')).toBeNull();
  });

  it('should remove a previously applied attribute when its value becomes rejected', async () => {
    const longValue = 'x'.repeat(8192);
    fixture.componentRef.setInput('viewModel', {
      url: '/safe',
      title: 'title',
      long: longValue
    });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: {
        href: '$vm().url',
        title: '$vm().title',
        'data-long': '$vm().long'
      }
    } as IFGDynamicItem);
    await settle(fixture);

    const host: HTMLElement = fixture.nativeElement.querySelector('test-simple');
    expect(host.getAttribute('href')).toBe('/safe');
    expect(host.getAttribute('title')).toBe('title');
    expect(host.getAttribute('data-long')).toBe(longValue);

    fixture.componentRef.setInput('viewModel', {
      url: 'javascript:alert(1)',
      title: { bad: true },
      long: 'x'.repeat(8193)
    });
    await settle(fixture);

    expect(host.getAttribute('href')).toBeNull();
    expect(host.getAttribute('title')).toBeNull();
    expect(host.getAttribute('data-long')).toBeNull();
  });

  it('should re-enable a control when the disabled key is deleted', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'test' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', disabled: true }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((formGroup.get('name') as unknown as FormControl).disabled).toBe(true);

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((formGroup.get('name') as unknown as FormControl).disabled).toBe(false);
  });

  it('should restore the previous disabled state when the disabled expression is unresolved', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'test' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', disabled: true }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((formGroup.get('name') as unknown as FormControl).disabled).toBe(true);

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', disabled: '$event.disabled' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((formGroup.get('name') as unknown as FormControl).disabled).toBe(false);
  });

  it('should normalize numeric and string disabled values', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: 'test' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', disabled: 1 }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((formGroup.get('name') as unknown as FormControl).disabled).toBe(true);

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', disabled: 0 }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((formGroup.get('name') as unknown as FormControl).disabled).toBe(false);

    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', disabled: 'true' }
    } as IFGDynamicItem);
    await settle(fixture);
    expect((formGroup.get('name') as unknown as FormControl).disabled).toBe(true);
  });

  it('should reset inputs whose keys are deleted from the configuration', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestWithInputsComponent,
      inputs: { value: 'set', count: 5 }
    } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).toContain('set-5');

    fixture.componentRef.setInput('configuration', {
      type: TestWithInputsComponent,
      inputs: {}
    } as IFGDynamicItem);
    await settle(fixture);
    expect(fixture.nativeElement.textContent).not.toContain('set-5');
  });

  it('should fall back to the literal value when the view model is missing', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestWithInputsComponent,
      inputs: { value: '$vm().name' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(fixture.nativeElement.textContent).toContain('$vm().name');

    expect((component as any).evaluateExpression('$vm().name', undefined)).toBe('$vm().name');
    expect((component as any).evaluateExpression('$event', undefined, undefined, true)).toBeUndefined();
    expect((component as any).evaluateExpression('$event', undefined, 1, false)).toBe('$event');
  });

  it('should expose ModelSignal helpers on $vm', () => {
    fixture.componentRef.setInput('expressionPolicy', { allowViewModelMutation: true });
    fixture.componentRef.setInput('viewModel', { count: 1 });

    (component as any).evaluateExpression(
      '$vm.update(current => ({ ...current, count: current.count + 1 }))',
      { count: 1 }
    );

    expect((component.viewModel() as any).count).toBe(2);
  });

  it('should not grant custom view-model methods named set or update through allowViewModelMutation', () => {
    const customSet = vi.fn(() => 'leaked');
    const customUpdate = vi.fn(() => 'leaked');
    const viewModel = { count: 1, set: customSet, update: customUpdate };

    fixture.componentRef.setInput('expressionPolicy', { allowViewModelMutation: true });
    fixture.componentRef.setInput('viewModel', viewModel);

    expect((component as any).evaluateExpression('$vm().set(1)', viewModel)).toBeUndefined();
    expect((component as any).evaluateExpression('$vm().update(() => 1)', viewModel)).toBeUndefined();
    expect(customSet).not.toHaveBeenCalled();
    expect(customUpdate).not.toHaveBeenCalled();

    (component as any).evaluateExpression('$vm.set(2)', 1);
    expect(component.viewModel()).toBe(2);
  });

  it('should reject overlapping alternation patterns', async () => {
    for (const pattern of ['(a|aa)+$', '(\\w|\\d)+$']) {
      const formGroup = new FormGroup({});
      fixture.componentRef.setInput('formGroup', formGroup);
      fixture.componentRef.setInput('viewModel', { name: '' });
      fixture.componentRef.setInput('configuration', {
        type: TestSimpleComponent,
        attributes: { name: 'name', pattern }
      } as IFGDynamicItem);
      await settle(fixture);

      const control = formGroup.get('name') as unknown as FormControl;
      control.setValue('a'.repeat(1000) + '!');
      expect(control.hasError('pattern')).toBe(false);
    }
  });

  it('should reject nested-quantifier pattern validators', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: '' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', pattern: '^(\\d+(?:\\d+)?)+$' }
    } as IFGDynamicItem);
    await settle(fixture);

    const control = formGroup.get('name') as unknown as FormControl;
    control.setValue('1'.repeat(20) + '!');
    expect(control.hasError('pattern')).toBe(false);
  });

  it('should detect nested-quantifier regex bypasses', () => {
    expect(isUnsafeRegex('^(\\d+(?:\\d+)?)+$')).toBe(true);
    expect(isUnsafeRegex('(a+)+$')).toBe(true);
    expect(isUnsafeRegex('(a?)+$')).toBe(true);
    expect(isUnsafeRegex('(a|aa)+$')).toBe(true);
    expect(isUnsafeRegex('(\\d+){2,}$')).toBe(true);
    expect(isUnsafeRegex('^\\d+$')).toBe(false);
    expect(isUnsafeRegex('^(?:ab)+$')).toBe(false);
    expect(isUnsafeRegex('(a+)?$')).toBe(false);
  });

  it('should bound pattern inputs without returning an ambiguous zero result', () => {
    expect(maxPatternInputLength('a*a*a')).toBe(1024);
    expect(maxPatternInputLength('a*a*a*a*b')).toBe(100);
    expect(maxPatternInputLength('^[a-z]+-[a-z]+-[a-z]+-[a-z]+-[a-z]+$')).toBe(0);
    expect(maxPatternInputLength('^a?a?a?a?a?a?a?a?a?a?a?$')).toBe(0);
  });

  it('should clone global/sticky regex validators without stateful flags', async () => {
    const formGroup = new FormGroup({});
    const pattern = /a/g;
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('viewModel', { name: '' });
    fixture.componentRef.setInput('configuration', {
      type: TestSimpleComponent,
      attributes: { name: 'name', pattern }
    } as IFGDynamicItem);
    await settle(fixture);

    const control = formGroup.get('name') as unknown as FormControl;
    control.setValue('a');
    expect(control.hasError('pattern')).toBe(false);
    control.setValue('a');
    expect(control.hasError('pattern')).toBe(false);
    control.setValue('b');
    expect(control.hasError('pattern')).toBe(true);
  });

  it('should preserve numeric-key objects when setting model paths', () => {
    const model: any = { a: { 0: { x: 1 } } };
    setModelPropertyValue(model, 'a.0.y', 2);

    expect(model.a[0].x).toBe(1);
    expect(model.a[0].y).toBe(2);
  });

  it('should report whether a model write was applied', () => {
    const accessorModel: Record<string, unknown> = {};
    Object.defineProperty(accessorModel, 'value', {
      enumerable: true,
      configurable: true,
      get(): string {
        return 'read';
      }
    });

    expect(setModelPropertyValue(accessorModel, 'value', 'write')).toBe(false);
    expect(accessorModel['value']).toBe('read');

    const target: any = {};
    expect(setModelPropertyValue(target, 'a.b', 2)).toBe(true);
    expect(target.a.b).toBe(2);
    expect(setModelPropertyValue(null, 'a', 1)).toBe(false);
    expect(setModelPropertyValue({}, 'a..b', 1)).toBe(false);
  });

  it('should reject malformed bracket paths', () => {
    expect(parsePath('a[0')).toBeNull();
    expect(parsePath('a.b[')).toBeNull();
    expect(parsePath('a..b')).toBeNull();
    expect(parsePath('a[]')).toBeNull();
    expect(parsePath('a[0].b')).toEqual(['a', '0', 'b']);
    expect(parsePath("a['b.c']")).toEqual(['a', 'b.c']);
  });

  it('should project nested items into the content slot', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestWithNgContentComponent,
      items: [{ type: TestSimpleComponent }]
    } as IFGDynamicItem);
    await settle(fixture);

    const host: HTMLElement = fixture.nativeElement.querySelector('test-with-ngcontent');
    expect(host).toBeTruthy();
    expect(host.querySelector('test-simple')).toBeTruthy();
  });

  it('should track projected item type identity without retaining strong references', () => {
    const typeKey = (component as any).typeKey.bind(component);
    const loaderA = () => Promise.resolve(TestSimpleComponent);
    const loaderB = () => Promise.resolve(TestSimpleComponent);

    expect((component as any)._typeIds).toBeInstanceOf(WeakMap);
    expect(typeKey(loaderA)).not.toBe(typeKey(loaderB));
    expect(typeKey(loaderA)).toBe(typeKey(loaderA));
    expect(typeKey(null)).toBe('null');
  });

  it('should reject configurations nested too deeply', async () => {
    let configuration: IFGDynamicItem = { type: TestSimpleComponent };
    for (let index = 0; index < 40; index++) {
      configuration = { type: TestWithNgContentComponent, items: [configuration] };
    }

    fixture.componentRef.setInput('configuration', configuration);
    await settle(fixture);

    expect(fixture.nativeElement.querySelector('test-simple')).toBeNull();
  });

  it('should reject configurations with too many nodes', async () => {
    const children = Array.from({ length: 700 }, () => ({
      type: TestSimpleComponent,
      items: [{ type: TestSimpleComponent }, { type: TestSimpleComponent }]
    }));

    fixture.componentRef.setInput('configuration', {
      type: TestWithNgContentComponent,
      items: children
    } as IFGDynamicItem);
    await settle(fixture);

    expect(fixture.nativeElement.querySelector('test-simple')).toBeNull();
  });

  it('should reject configurations with too many keys', async () => {
    const inputs: Record<string, unknown> = {};
    for (let index = 0; index < 101; index++) {
      inputs[`input${index}`] = index;
    }

    fixture.componentRef.setInput('configuration', { type: TestWithInputsComponent, inputs } as IFGDynamicItem);
    await settle(fixture);

    expect(fixture.nativeElement.querySelector('test-with-inputs')).toBeNull();
  });

  it('should not write form values into non-plain objects', () => {
    const marker = new TestMarker('keep');
    const model: any = { marker };

    setModelPropertyValue(model, 'marker.label', 'changed');

    expect(marker.label).toBe('keep');
  });

  it('should propagate validator validity to the parent FormGroup', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('viewModel', {});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'email', required: true }
    } as IFGDynamicItem);
    await settle(fixture);

    const control = formGroup.get('email');
    expect(control).toBeTruthy();
    expect(control!.valid).toBe(false);
    expect(formGroup.valid).toBe(false);
    expect(formGroup.status).toBe('INVALID');
  });

  it('should clear parent validity when a managed validator is removed', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('viewModel', {});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'email', required: true }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(formGroup.valid).toBe(false);

    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'email' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(formGroup.get('email')!.valid).toBe(true);
    expect(formGroup.valid).toBe(true);
  });

  it('should propagate disabled status to the parent FormGroup', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('viewModel', {});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'email', disabled: true }
    } as IFGDynamicItem);
    await settle(fixture);

    const control = formGroup.get('email');
    expect(control).toBeTruthy();
    expect(control!.disabled).toBe(true);
    expect(formGroup.status).toBe('DISABLED');
  });

  it('should remove managed validators from a reused control on destroy', async () => {
    const formGroup = new FormGroup({});
    const existing = new FormControl('');
    formGroup.addControl('reused', existing);

    fixture.componentRef.setInput('viewModel', {});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('formControlPolicy', { allowExistingControls: true });
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'reused', required: true }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(existing.valid).toBe(false);
    expect(formGroup.valid).toBe(false);

    fixture.destroy();

    expect(formGroup.get('reused')).toBe(existing);
    expect(existing.valid).toBe(true);
    expect(formGroup.valid).toBe(true);
  });

  it('should synchronize external viewModel changes into the control', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('viewModel', { email: 'first' });
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'email' }
    } as IFGDynamicItem);
    await settle(fixture);

    const control = formGroup.get('email')!;
    expect(control.value).toBe('first');

    fixture.componentRef.setInput('viewModel', { email: 'second' });
    await settle(fixture);

    expect(control.value).toBe('second');
  });

  it('should synchronize changed Date values into the control', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('viewModel', { when: new Date(0) });
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'when' }
    } as IFGDynamicItem);
    await settle(fixture);

    const control = formGroup.get('when') as unknown as FormControl;
    expect((control.value as Date).getTime()).toBe(0);

    fixture.componentRef.setInput('viewModel', { when: new Date(1000) });
    await settle(fixture);

    expect((control.value as Date).getTime()).toBe(1000);
  });

  it('should synchronize sparse array length changes into the control', async () => {
    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('viewModel', { items: [] });
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'items' }
    } as IFGDynamicItem);
    await settle(fixture);

    const control = formGroup.get('items') as unknown as FormControl;
    expect((control.value as unknown[]).length).toBe(0);

    fixture.componentRef.setInput('viewModel', { items: new Array(3) });
    await settle(fixture);

    expect((control.value as unknown[]).length).toBe(3);
  });

  it('should not execute view-model getters when wiring a form control', async () => {
    let called = false;
    const viewModel: Record<string, unknown> = {};
    Object.defineProperty(viewModel, 'email', {
      enumerable: true,
      get(): string {
        called = true;
        return 'secret';
      }
    });

    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('viewModel', viewModel);
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'email' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect(formGroup.get('email')).toBeTruthy();
    expect(called).toBe(false);
  });

  it('should not invoke view-model accessors when the control value changes', async () => {
    let called = false;
    const viewModel: Record<string, unknown> = {};
    Object.defineProperty(viewModel, 'email', {
      enumerable: true,
      configurable: true,
      get(): string {
        called = true;
        return 'secret';
      },
      set(): void {
        called = true;
      }
    });

    const formGroup = new FormGroup({});
    fixture.componentRef.setInput('viewModel', viewModel);
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'email' }
    } as IFGDynamicItem);
    await settle(fixture);

    (formGroup.get('email') as unknown as FormControl).setValue('next');
    await settle(fixture);

    expect(called).toBe(false);
  });

  it('should not create a component when destroyed while loading', async () => {
    let resolveType: (type: Type<unknown>) => void = () => {};
    const pending = new Promise<Type<unknown>>((resolve) => {
      resolveType = resolve;
    });

    fixture.componentRef.setInput('typePolicy', { allowFunctionTypes: true });
    fixture.componentRef.setInput('configuration', { type: pending } as IFGDynamicItem);
    fixture.detectChanges();

    fixture.destroy();
    resolveType(TestSimpleComponent);
    await pending;
    await Promise.resolve();

    expect((component as any)._componentRef).toBeUndefined();
  });

  it('should ignore invalid nested items instead of rejecting the tree', async () => {
    fixture.componentRef.setInput('configuration', {
      type: TestWithNgContentComponent,
      items: [
        { type: TestSimpleComponent },
        null,
        42,
        { type: TestAlternateComponent }
      ]
    } as unknown as IFGDynamicItem);
    await settle(fixture);

    expect(fixture.nativeElement.querySelector('test-simple')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('test-alternate')).toBeTruthy();
  });

  it('should start reusing a pre-existing control when the policy changes', async () => {
    const formGroup = new FormGroup({});
    const existing = new FormControl('initial');
    formGroup.addControl('shared', existing);

    fixture.componentRef.setInput('viewModel', {});
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('configuration', {
      type: TestCvaComponent,
      attributes: { name: 'shared' }
    } as IFGDynamicItem);
    await settle(fixture);

    expect((component as any)._form.formControl).toBeUndefined();

    fixture.componentRef.setInput('formControlPolicy', { allowExistingControls: true });
    await settle(fixture);

    expect((component as any)._form.formControl).toBe(existing);
    expect(formGroup.get('shared')).toBe(existing);
  });
});

describe('FGDynamicComponent with an OnPush host', () => {
  let hostFixture: ComponentFixture<TestOnPushHostComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestOnPushHostComponent]
    }).compileComponents();

    hostFixture = TestBed.createComponent(TestOnPushHostComponent);
  });

  it('should retry rejected wiring after the blocker is removed without an input change', async () => {
    await settle(hostFixture);
    const host = hostFixture.componentInstance;
    expect(host.formGroup.get('name')).toBeInstanceOf(FormControl);
    expect(host.formGroup.get('name')?.value).toBe('host');

    host.formGroup.removeControl('name');
    await settle(hostFixture);

    const control = host.formGroup.get('name');
    expect(control).toBeInstanceOf(FormControl);
    expect(control?.value).toBe('host');
  });
});

@Component({
  selector: 'test-validating',
  template: '',
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => TestValidatingComponent), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => TestValidatingComponent), multi: true }
  ]
})
class TestValidatingComponent {
  writeValue(): void {}
  registerOnChange(): void {}
  registerOnTouched(): void {}
  validate() { return { alwaysInvalid: true }; }
}

describe('FGDynamicComponent validation fixes', () => {
  async function render(configuration: IFGDynamicItem, formGroup = new FormGroup<any>({})) {
    const fixture = TestBed.createComponent(FGDynamicComponent);
    fixture.componentRef.setInput('configuration', configuration);
    fixture.componentRef.setInput('viewModel', {});
    fixture.componentRef.setInput('formGroup', formGroup);
    for (let i = 0; i < 4; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
    }
    return { fixture, formGroup };
  }

  const field = (attributes: Record<string, unknown>): IFGDynamicItem =>
    ({ type: TestValidatingComponent, attributes: { name: 'x', ...attributes } });

  it('accepts string values for validators', async () => {
    const { formGroup } = await render(field({ required: 'true', minlength: '5' }));
    const control = formGroup.get('x')!;
    expect(control.hasError('required')).toBe(true);
    control.setValue('abc');
    expect(control.hasError('minlength')).toBe(true);
  });

  it('applies and removes the component NG_VALIDATORS', async () => {
    const reused = new FormControl('');
    const fixtureResult = await (async () => {
      const fixture = TestBed.createComponent(FGDynamicComponent);
      fixture.componentRef.setInput('formControlPolicy', { allowExistingControls: true });
      fixture.componentRef.setInput('configuration', field({}));
      fixture.componentRef.setInput('viewModel', {});
      fixture.componentRef.setInput('formGroup', new FormGroup({ x: reused }));
      fixture.detectChanges();
      await fixture.whenStable();
      return fixture;
    })();
    expect(reused.hasError('alwaysInvalid')).toBe(true);
    fixtureResult.destroy();
    expect(reused.valid).toBe(true);
  });

  it('bounds the input of patterns with many quantifiers', async () => {
    const { formGroup } = await render(field({ pattern: 'a*a*a*a*b' }));
    const control = formGroup.get('x')!;
    const start = performance.now();
    control.setValue('a'.repeat(1000));
    expect(performance.now() - start).toBeLessThan(500);
    expect(control.hasError('pattern')).toBe(true);
  });

  it('keeps ordinary patterns working', async () => {
    const { formGroup } = await render(field({ pattern: '[^@]+@[^@]+\\.[a-z]{2,}' }));
    const control = formGroup.get('x')!;
    control.setValue('ada@example.com');
    expect(control.hasError('pattern')).toBe(false);
    control.setValue('ada');
    expect(control.hasError('pattern')).toBe(true);
  });

  it('keeps enforcing patterns whose quantifiers exceed safety bounds', async () => {
    const patterns = [
      '^[a-z]+-[a-z]+-[a-z]+-[a-z]+-[a-z]+$',
      '^a?a?a?a?a?a?a?a?a?a?a?$'
    ];
    for (const pattern of patterns) {
      const { formGroup } = await render(field({ pattern }));
      const control = formGroup.get('x')!;
      control.setValue('b');
      expect(control.hasError('pattern')).toBe(true);
    }
  });
});

describe('class instance view models', () => {
  class Address { city = 'Rome'; }
  class Person {
    address = new Address();
    name = 'Ada';
    get upper() { return this.name.toUpperCase(); }
  }

  async function type(name: string, allowClassInstances: boolean, model: unknown = new Person()) {
    const formGroup = new FormGroup<any>({});
    const fixture = TestBed.createComponent(FGDynamicComponent);
    fixture.componentRef.setInput('configuration', { type: TestSimpleComponent, attributes: { name } });
    fixture.componentRef.setInput('viewModel', model);
    fixture.componentRef.setInput('formGroup', formGroup);
    fixture.componentRef.setInput('formControlPolicy', { allowClassInstances });
    fixture.detectChanges();
    await fixture.whenStable();
    formGroup.get(name)!.setValue('new');
    return fixture.componentInstance.viewModel() as any;
  }

  it('leaves them untouched by default', async () => {
    const model = new Person();
    expect(await type('name', false, model)).toBe(model);
    expect(model.name).toBe('Ada');
  });

  it('writes to a clone that keeps the class when enabled', async () => {
    const model = new Person();
    const result = await type('name', true, model);
    expect(result).not.toBe(model);
    expect(result).toBeInstanceOf(Person);
    expect(result.upper).toBe('NEW');
    expect(model.name).toBe('Ada');
  });

  it('writes nested instances', async () => {
    const result = await type('address.city', true);
    expect(result.address).toBeInstanceOf(Address);
    expect(result.address.city).toBe('new');
  });

  it('never shadows class accessors', async () => {
    const model = new Person();
    const result = await type('upper', true, model);
    expect(result).toBe(model);
    expect(Object.hasOwn(result, 'upper')).toBe(false);
  });

  it('never writes into built-in objects', async () => {
    const result = await type('data.size', true, { data: new Map() });
    expect(Object.hasOwn(result.data, 'size')).toBe(false);
  });

  it('writes to a clone of a frozen class instance', async () => {
    const model = Object.freeze(new Person());
    const result = await type('name', true, model);
    expect(result).not.toBe(model);
    expect(result).toBeInstanceOf(Person);
    expect(result.name).toBe('new');
    expect(model.name).toBe('Ada');
  });

  it('does not invoke Symbol.toStringTag accessors on class instances', async () => {
    let calls = 0;
    class TaggedPerson extends Person {
      get [Symbol.toStringTag](): string {
        calls++;
        return 'Person';
      }
    }
    const model = new TaggedPerson();
    const result = await type('name', true, model);
    expect(calls).toBe(0);
    expect(result).toBe(model);
    expect(model.name).toBe('Ada');
  });
});
