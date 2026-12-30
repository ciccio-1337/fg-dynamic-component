import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ComponentRef, DoCheck, ElementRef, Injector, InputSignal, ModelSignal, OnChanges, OnDestroy, Renderer2, Signal, SimpleChanges, Type, ViewContainerRef, computed, inject, input, model, viewChild, viewChildren } from '@angular/core';
import { FormGroup, NgControl } from '@angular/forms';
import { FORBIDDEN_PATH_SEGMENTS } from './model-path';
import { evaluateSafeExpression, type FGDynamicAllowedMethod } from './safe-expression';
import { FGAttributeBinder } from './attribute-binder';
import { FGFormBinder } from './form-binder';
import { logError, logWarning } from './logging';

export type { FGDynamicAllowedMethod } from './safe-expression';
const VM_EXPRESSION_PATTERN = /\$vm\b/;
const EVENT_EXPRESSION_PATTERN = /\$(?:event|ev)\b/;

export type FGDynamicType = Type<unknown> | Promise<Type<unknown>> | (() => Promise<Type<unknown>>);

export interface IFGDynamicItem {
    type?: string | FGDynamicType;
    inputs?: Record<string, unknown>;
    outputs?: Record<string, string | Function>;
    attributes?: Record<string, unknown>;
    items?: IFGDynamicItem[];
}

/**
 * Controls what expressions may do. By default expressions are read-only and
 * can only call native built-ins and `$vm()`; custom view-model methods and
 * view-model mutation require an explicit opt-in.
 */
export interface IFGDynamicExpressionPolicy {
    /** Allow calling any method reachable from the view model. Defaults to `false`. */
    allowCustomMethods?: boolean;
    /**
     * Methods that may be called when `allowCustomMethods` is `false`.
     * String entries are scoped to `$vm` and the value returned by `$vm()`;
     * use `{ name, receiver: 'any' }` or `{ name, on }` to grant a nested method.
     */
    allowedMethods?: readonly (string | FGDynamicAllowedMethod)[];
    /** Expose `$vm.set` and `$vm.update`. Defaults to `false`. */
    allowViewModelMutation?: boolean;
}

/**
 * Controls how the dynamic component interacts with the host `FormGroup`.
 * By default pre-existing controls and nested groups are not reused.
 */
export interface IFGDynamicFormPolicy {
    /** Reuse controls/groups that already exist in the supplied `FormGroup`. */
    allowExistingControls?: boolean;
    /** Optional allowlist of form control names (the evaluated `attributes.name`). */
    allowedControlNames?: readonly string[];
    /**
     * Write form values back into class instances. The model is cloned keeping
     * its prototype: constructors do not run and `#private` fields are not
     * copied, so enable it only for simple data classes. Defaults to `false`.
     */
    allowClassInstances?: boolean;
}

/**
 * Controls which component `type` values are accepted.
 * Promise/loader values are rejected unless explicitly enabled.
 */
export interface IFGDynamicTypePolicy {
    /** Allow promise-returning and function loader `type` values. Defaults to `false`. */
    allowFunctionTypes?: boolean;
    /** Require an explicit scoped registry instead of the global default. */
    requireScopedRegistry?: boolean;
}

/**
 * Controls which DOM attributes may be applied. `strict` is intended for
 * untrusted configurations and disables UI-redress/DOM-clobbering attributes.
 */
export interface IFGDynamicAttributePolicy {
    /** Disallow `id`, `class`, `for`, `href` and `src`. Defaults to `false`. */
    strict?: boolean;
    /**
     * Allow `href`/`src` to point at other origins (including protocol-relative
     * URLs). Defaults to `false`: relative and same-origin URLs only, so an
     * untrusted configuration cannot exfiltrate view-model data by rendering a
     * request to an attacker-controlled host.
     */
    allowExternalUrls?: boolean;
}

const MAX_CONFIGURATION_ITEMS = 1000;
const MAX_CONFIGURATION_DEPTH = 32;
const MAX_TOTAL_CONFIGURATION_NODES = 2000;
const MAX_CONFIGURATION_KEYS = 100;
const MAX_CONFIGURATION_KEY_LENGTH = 128;

/**
 * A scoped component registry. Backed by a `Map`, so lookups never walk the
 * prototype chain and names such as `__proto__` or `constructor` are ordinary keys.
 *
 * Use one registry per rendering context (e.g. per plugin or tenant) so a
 * configuration can only select components that were explicitly registered for
 * that context.
 */
export class FGDynamicRegistry {
    private readonly _components = new Map<string, FGDynamicType>();

    register(name: string, type: FGDynamicType): void {
        if (typeof name === 'string' && name.length > 0 && type) {
            this._components.set(name, type);
        }
    }

    get(name: string): FGDynamicType | undefined {
        return typeof name === 'string' ? this._components.get(name) : undefined;
    }

    has(name: string): boolean {
        return typeof name === 'string' && this._components.has(name);
    }

    unregister(name: string): boolean {
        return this._components.delete(name);
    }

    clear(): void {
        this._components.clear();
    }

    get names(): string[] {
        return Array.from(this._components.keys());
    }
}

/**
 * Declare components to dynamically load in static and/or dynamic way using the FGDynamicService.
 *
 * The static registry is global. For untrusted or multi-tenant configurations,
 * create a scoped registry with `FGDynamicService.createRegistry()` and pass it
 * to `<fg-dynamic [registry]="registry">`.
 */
export class FGDynamicService {
    private static readonly _defaultRegistry = new FGDynamicRegistry();

    static get registry(): FGDynamicRegistry {
        return FGDynamicService._defaultRegistry;
    }

    static createRegistry(): FGDynamicRegistry {
        return new FGDynamicRegistry();
    }

    static registerComponent(name: string, type: FGDynamicType): void {
        FGDynamicService._defaultRegistry.register(name, type);
    }

    static getComponent(name: string): FGDynamicType | undefined {
        return FGDynamicService._defaultRegistry.get(name);
    }

    static hasComponent(name: string): boolean {
        return FGDynamicService._defaultRegistry.has(name);
    }

    static unregisterComponent(name: string): boolean {
        return FGDynamicService._defaultRegistry.unregister(name);
    }

    static clearRegistry(): void {
        FGDynamicService._defaultRegistry.clear();
    }
}

/**
 * Create a standalone signals based dynamic components tree through a JSON configuration with full
 * life-cycle support for inputs, outputs, attributes, reactive forms and expressions binding evaluation.
 */
@Component({
	selector: 'fg-dynamic',
	template: `
        <ng-container #viewContainer></ng-container>
        @for (item of items(); track $index) {
            <fg-dynamic #dynamicItem [configuration]="item" [(viewModel)]="viewModel" [formGroup]="formGroup()" [registry]="registry()" [expressionPolicy]="expressionPolicy()" [formControlPolicy]="formControlPolicy()" [typePolicy]="typePolicy()" [attributePolicy]="attributePolicy()" [depth]="depth() + 1" />
        }
    `,
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: true,
	styles: [`:host { display: contents; }`]
})
export class FGDynamicComponent implements OnChanges, DoCheck, OnDestroy {
	configuration: InputSignal<IFGDynamicItem> = input.required<IFGDynamicItem>();
	viewModel: ModelSignal<unknown> = model<unknown>();
	formGroup: InputSignal<FormGroup> = input<FormGroup>();
	registry: InputSignal<FGDynamicRegistry> = input<FGDynamicRegistry>(FGDynamicService.registry);
	expressionPolicy: InputSignal<IFGDynamicExpressionPolicy> = input<IFGDynamicExpressionPolicy>({});
	formControlPolicy: InputSignal<IFGDynamicFormPolicy> = input<IFGDynamicFormPolicy>({});
	typePolicy: InputSignal<IFGDynamicTypePolicy> = input<IFGDynamicTypePolicy>({});
	attributePolicy: InputSignal<IFGDynamicAttributePolicy> = input<IFGDynamicAttributePolicy>({});
	/** Current nesting depth; used to bound recursive configurations. */
	depth: InputSignal<number> = input<number>(0);

    /**
     * Cached structural validation for the current configuration. Both
     * `ngOnChanges` and `items` read this computed, so the tree is validated
     * once per signal change rather than twice.
     */
    private readonly _configurationIsValid: Signal<boolean> = computed((): boolean =>
        this.validateConfiguration(this.configuration()));

    /**
     * Child items, capped to avoid pathological configurations blocking the
     * renderer. Non-object entries are ignored. Structural limits (depth, node
     * count, cycles) are enforced by `_configurationIsValid`.
     */
    protected readonly items: Signal<readonly IFGDynamicItem[]> = computed((): readonly IFGDynamicItem[] => {
        if (this.depth() >= MAX_CONFIGURATION_DEPTH || !this._configurationIsValid()) {
            return [];
        }
        const configuration = this.configuration();
        if (configuration == null || typeof configuration !== 'object' || Array.isArray(configuration)) {
            return [];
        }
        const items = (configuration as IFGDynamicItem).items;
        if (!Array.isArray(items)) {
            return [];
        }
        return items
            .filter((item: unknown): item is IFGDynamicItem => item != null && typeof item === 'object' && !Array.isArray(item))
            .slice(0, MAX_CONFIGURATION_ITEMS);
    });

	private _viewContainerRef: Signal<ViewContainerRef> = viewChild.required('viewContainer', {
        read: ViewContainerRef
    });
    private _dynamicItems: Signal<readonly ElementRef<unknown>[]> = viewChildren('dynamicItem', {
        read: ElementRef
    });
	private _componentRef?: ComponentRef<unknown>;
    private _renderer: Renderer2 = inject(Renderer2);
    private _outputsSubscriptions: Array<{ unsubscribe(): void }> = [];
    private _currentOutputsConfig?: Record<string, string | Function>;
    private _component?: Type<unknown>;
    private _injector: Injector = inject(Injector);
    private _changeDetectorRef: ChangeDetectorRef = inject(ChangeDetectorRef);
    private _ngOnChangesCounter = 0;
    private _retryFromBlockerPending = false;
    private _destroyed = false;
    private readonly _form: FGFormBinder = new FGFormBinder({
        configuration: this.configuration,
        formGroup: this.formGroup,
        formControlPolicy: this.formControlPolicy,
        viewModel: this.viewModel,
        changeDetectorRef: this._changeDetectorRef,
        componentRef: () => this._componentRef,
        recreate: () => this.cleanup(),
        evaluate: (value, viewModel) => this.evaluateExpression(value, viewModel)
    });
    private readonly _attributes: FGAttributeBinder = new FGAttributeBinder({
        renderer: this._renderer,
        element: () => this._componentRef?.location?.nativeElement,
        configuration: () => this.configuration(),
        attributePolicy: () => this.attributePolicy(),
        viewModel: () => this.getViewModelValue(),
        evaluate: (value, viewModel) => this.evaluateExpression(value, viewModel)
    });
    private _lastProjectedItemsSignature?: string;
    private readonly _typeIds = new WeakMap<object, number>();
    private _nextTypeId = 1;
    /** Input names currently set on the dynamic component. */
    private _appliedInputs = new Set<string>();

    /**
     * Removing/replacing the control that blocked a form wiring attempt does
     * not change any component input, so `ngOnChanges` will not run on its own.
     * Re-check the recorded blocker on every change detection pass and schedule
     * the normal update flow when it is gone.
     */
    ngDoCheck(): void {
        if (this._destroyed || this._retryFromBlockerPending || !this._componentRef
            || !this._form.hasBlocker || this._form.formControl !== undefined) {
            return;
        }

        const formGroup = this.formGroup();
        const controlName = this._form.resolveFormControlName();
        const desiredGroup = formGroup && controlName ? formGroup : undefined;

        if (this._form.isWiringBlockerCleared(desiredGroup)) {
            this._retryFromBlockerPending = true;
            void this.ngOnChanges();
        }
    }

    /**
     * A callback method that is invoked immediately after the default change
     * detector has checked data-bound properties if at least one has changed,
     * and before the view and content children are checked.
     */
    async ngOnChanges(changes?: SimpleChanges): Promise<void> {
        if (this._destroyed) {
            return;
        }

        const counter = ++this._ngOnChangesCounter;
        try {
            const configuration = this.configuration();
            if (configuration != null && (typeof configuration !== 'object' || Array.isArray(configuration))) {
                logError('Invalid configuration: expected an object.');
                this.clearResolvedComponent(counter);
                return;
            }

            if (!this._configurationIsValid()) {
                logError('Invalid configuration: it exceeds the structural limits.');
                this.clearResolvedComponent(counter);
                return;
            }

            // Lazy-load a component. Resolutions from older change-detection
            // generations are rejected inside `loadComponentAsync`.
            await this.loadComponentAsync(counter);

            if (this._destroyed || counter !== this._ngOnChangesCounter) {
                return;
            }

            // If projected items changed, we need to recreate the component to update projectableNodes
            const items = this.items();
            const itemsSignature = items.length > 0
                ? `${items.length}:${items.map((item: IFGDynamicItem, index: number): string => `${index}:${this.typeKey(item?.type)}`).join('|')}`
                : '';
            if (this._componentRef && this._lastProjectedItemsSignature !== itemsSignature) {
                this.cleanup();
                this._lastProjectedItemsSignature = itemsSignature;
            } else if (!this._componentRef) {
                this._lastProjectedItemsSignature = itemsSignature;
            }

            // Recreate the component when the form wiring (group/name) changed.
            this._form.rewireFormIfNeeded();

            // Instantiates a single component and inserts its host view into this container.
            this.createComponent();

            if (this._destroyed || counter !== this._ngOnChangesCounter) {
                return;
            }

            // Updates specified input names to new values.
            this.setInputs();
            // Disables/enables the control.
            this._form.setFormControlStatus();
            // Add synchronous validators to this control.
            this._form.setFormControlValidators();
            // Reflect external view-model changes into the control.
            this._form.syncFormControlFromViewModel();
            // Set attribute values for an element in the DOM.
            this._attributes.apply();
            // Re-wire outputs if they changed
            this.handleOutputsIfChanged();
            // Ensure change detection
            if (this._componentRef?.changeDetectorRef) {
                this._componentRef.changeDetectorRef.markForCheck();
            }
        } catch (error) {
            if (counter === this._ngOnChangesCounter) {
                logError('Error during component initialization.', error);
                this.clearResolvedComponent(counter);
            }
        } finally {
            this._retryFromBlockerPending = false;
        }
    }

    /** Short identity for a configured type, instead of stringifying its source. */
    private typeKey(type: IFGDynamicItem['type']): string {
        if (type == null || (typeof type !== 'function' && typeof type !== 'object')) {
            return String(type);
        }
        const key = type as object;
        let id = this._typeIds.get(key);
        if (id === undefined) {
            id = this._nextTypeId++;
            this._typeIds.set(key, id);
        }
        return `#${id}`;
    }

    /**
     * Destroys the rendered component when it no longer has a resolvable type.
     * Ignored when a newer `ngOnChanges` generation has started.
     */
    private clearResolvedComponent(counter: number): void {
        if (this._destroyed || counter !== this._ngOnChangesCounter) {
            return;
        }
        this._component = undefined;
        if (this._componentRef) {
            this.cleanup();
        }
    }

    /**
     * Validates the whole configuration subtree before rendering. Rejects
     * excessive depth, node count, key counts, oversized keys and cycles.
     * The check is iterative so a hostile configuration cannot overflow the
     * JavaScript stack during validation itself.
     */
    private validateConfiguration(configuration: IFGDynamicItem | null | undefined): boolean {
        if (configuration == null) {
            return true;
        }

        const stats = this.collectConfigurationStats(configuration);
        if (!stats) {
            return false;
        }

        return this.depth() + stats.maxDepth <= MAX_CONFIGURATION_DEPTH
            && stats.nodes <= MAX_TOTAL_CONFIGURATION_NODES;
    }

    private collectConfigurationStats(configuration: IFGDynamicItem): { nodes: number; maxDepth: number } | null {
        const stack: Array<{ item: unknown; depth: number }> = [{ item: configuration, depth: 0 }];
        const seen = new WeakSet<object>();
        let nodes = 0;
        let maxDepth = 0;

        while (stack.length > 0) {
            const current = stack.pop()!;
            const item = current.item;

            if (item == null || typeof item !== 'object' || Array.isArray(item)) {
                if (current.depth === 0) {
                    return null;
                }
                // Invalid nested entries are filtered out by `items`; skip them
                // here instead of rejecting the whole configuration tree.
                continue;
            }
            if (seen.has(item)) {
                // Reject cycles and repeated references to the same node.
                return null;
            }
            seen.add(item);

            nodes++;
            if (nodes > MAX_TOTAL_CONFIGURATION_NODES || current.depth > MAX_CONFIGURATION_DEPTH) {
                return null;
            }
            if (current.depth > maxDepth) {
                maxDepth = current.depth;
            }

            for (const field of ['inputs', 'attributes', 'outputs'] as const) {
                const map = (item as Record<string, unknown>)[field];
                if (map == null) {
                    continue;
                }
                if (typeof map !== 'object' || Array.isArray(map)) {
                    return null;
                }

                const keys = Object.keys(map as Record<string, unknown>);
                if (keys.length > MAX_CONFIGURATION_KEYS) {
                    return null;
                }
                if (keys.some((key: string): boolean => key.length > MAX_CONFIGURATION_KEY_LENGTH
                    || FORBIDDEN_PATH_SEGMENTS.has(key.toLowerCase()))) {
                    return null;
                }
            }

            const items = (item as Record<string, unknown>)['items'];
            if (items == null) {
                continue;
            }
            if (!Array.isArray(items) || items.length > MAX_CONFIGURATION_ITEMS) {
                return null;
            }

            for (const child of items) {
                stack.push({ item: child, depth: current.depth + 1 });
            }
        }

        return { nodes, maxDepth };
    }

    /**
     * A method to lazy-load a component.
     */
    private async loadComponentAsync(counter: number): Promise<void> {
        const configurationType = this.configuration()?.type;

        if (configurationType == null) {
            this.clearResolvedComponent(counter);
            return;
        }

        if (typeof configurationType === 'string'
            && this.typePolicy()?.requireScopedRegistry === true
            && this.isUsingGlobalRegistry()) {
            logWarning('A scoped registry is required by typePolicy but only the global registry is available.');
            this.clearResolvedComponent(counter);
            return;
        }

        let candidate: FGDynamicType | undefined;

        if (typeof configurationType === 'string') {
            candidate = this.getRegistry().get(configurationType);
            if (candidate == null) {
                logWarning(`Component type "${configurationType}" not found in the registry.`);
                this.clearResolvedComponent(counter);
                return;
            }
        } else {
            candidate = configurationType;
        }

        if (!this.isCandidateAllowed(candidate)) {
            logWarning('Component type was rejected by typePolicy (function/promise types are disabled).');
            this.clearResolvedComponent(counter);
            return;
        }

        try {
            const resolved = this.resolveCandidate(candidate);
            const resolvedType = this.isPromiseLike(resolved) ? await resolved : resolved;

            // Ignore resolutions that belong to a superseded configuration.
            if (counter !== this._ngOnChangesCounter) {
                return;
            }

            if (!resolvedType) {
                this.clearResolvedComponent(counter);
                return;
            }

            // Only re-assign when the resolved type actually changed, so that subsequent
            // input/attribute updates don't tear down the already-instantiated component.
            if (this._component !== resolvedType) {
                this.cleanup();
                this._component = resolvedType;
            }
        } catch (error) {
            if (counter !== this._ngOnChangesCounter) {
                return;
            }
            logError('Unable to resolve the dynamic component type.', error);
            this.clearResolvedComponent(counter);
        }
    }

    private isPromiseLike(value: unknown): value is PromiseLike<unknown> {
        return value != null
            && (typeof value === 'object' || typeof value === 'function')
            && typeof (value as { then?: unknown }).then === 'function';
    }

    private resolveCandidate(candidate: unknown): Type<unknown> | PromiseLike<Type<unknown> | undefined> | undefined {
        if (candidate == null) {
            return undefined;
        }

        if (this.isPromiseLike(candidate)) {
            return Promise.resolve(candidate).then((resolved: unknown): Type<unknown> | undefined => this.toComponentType(resolved));
        }

        if (typeof candidate === 'function') {
            // Never invoke an Angular component/directive/pipe class: it is a type, not a loader.
            if (this.isAngularComponentType(candidate)) {
                return candidate as Type<unknown>;
            }

            // A function with declared parameters cannot be a lazy loader (loaders are zero-arity).
            if (candidate.length > 0) {
                return candidate as Type<unknown>;
            }

            const result: unknown = (candidate as () => unknown)();

            if (this.isPromiseLike(result)) {
                return Promise.resolve(result).then((resolved: unknown): Type<unknown> | undefined => this.toComponentType(resolved));
            }

            return this.toComponentType(result);
        }

        logWarning('Invalid component type in configuration.');
        return undefined;
    }

    private toComponentType(resolved: unknown): Type<unknown> | undefined {
        if (typeof resolved === 'function') {
            return resolved as Type<unknown>;
        }

        logWarning('Component loader did not resolve to a component type.');
        return undefined;
    }

    private isAngularComponentType(candidate: Function): boolean {
        const metadata = candidate as unknown as Record<string, unknown>;
        return Boolean(
            metadata['ɵcmp'] ||
            metadata['ɵdir'] ||
            metadata['ɵpipe'] ||
            metadata['ɵfac'] ||
            metadata['ngComponentDef'] ||
            metadata['ngDirectiveDef']
        );
    }

    /**
     * Function loaders and thenables execute host code, so they are only
     * accepted when the host opts in. Angular component classes stay allowed.
     */
    private isCandidateAllowed(candidate: unknown): boolean {
        if (candidate == null) {
            return false;
        }
        if (this.typePolicy()?.allowFunctionTypes === true) {
            return true;
        }
        return typeof candidate === 'function' && this.isAngularComponentType(candidate);
    }

    private isUsingGlobalRegistry(): boolean {
        const registry = this.registry();
        return registry == null || registry === FGDynamicService.registry;
    }

    private getRegistry(): FGDynamicRegistry {
        return this.registry() ?? FGDynamicService.registry;
    }

    /**
     * Instantiates a single component and inserts its host view into this container.
     */
    private createComponent(): void {
        // If the component type changed, clean up and recreate it.
        if (this._componentRef && this._component !== this._componentRef.componentType) {
            this.cleanup();
        }

        if (this._component && !this._componentRef && this._viewContainerRef()) {
            let injector: Injector | undefined = undefined;
            const formGroup = this.formGroup();
            const controlName = this._form.resolveFormControlName();

            if (formGroup && controlName) {
                // Synchronizes a standalone FormControl instance to a form control element.
                const directive = this._form.createDirective();

                // Creates a new injector instance that provides one or more dependencies, according to a given type or types of StaticProvider.
                injector = Injector.create({
                    providers: [{
                        provide: NgControl,
                        useValue: directive
                    }],
                    parent: this._injector
                });
            }

            // Instantiates a single component and inserts its host view into this container.
            const dynamicItems = this._dynamicItems();
            this._componentRef = this._viewContainerRef().createComponent(this._component, {
                projectableNodes: dynamicItems && dynamicItems.length > 0 ? [dynamicItems.map((e: ElementRef<unknown>): Node => e.nativeElement as Node)] : undefined,
                injector: injector
            });

            // When a view uses the ChangeDetectionStrategy#OnPush (checkOnce) change detection strategy, explicitly marks the view as changed so that it can be checked again.
            // Components are normally marked as dirty (in need of rerendering) when inputs have changed or events have fired in the view.
            // Call this method to ensure that a component is checked even if these triggers have not occurred.
            if (this._componentRef?.changeDetectorRef) {
                this._componentRef.changeDetectorRef.markForCheck();
            }

            // Register handlers for those events by subscribing to an instance.
            this.handleOutputs();
            // Construct and attach a FormControl with an initial value.
            this._form.wireFormControl();
        }
    }

    /**
     * Register handlers for those events by subscribing to an instance.
     * Supports both `EventEmitter` (`@Output`) and signal outputs created with `output()`.
     */
    private handleOutputs(): void {
        // Clean up existing subscriptions
        if (this._outputsSubscriptions && this._outputsSubscriptions.length > 0) {
            this._outputsSubscriptions.forEach((s: { unsubscribe(): void }): void => {
                try {
                    s.unsubscribe();
                } catch (e) {
                    // Ignore
                }
            });
            this._outputsSubscriptions = [];
        }

        const outputs = this.configuration()?.outputs;
        this._currentOutputsConfig = outputs ? { ...outputs } : undefined;

        if (outputs && typeof outputs === 'object' && this._componentRef?.instance) {
            const instance = this._componentRef.instance as Record<string, unknown>;

            for (const outputName of Object.keys(outputs)) {
                const emitter = instance[outputName];

                if (!this.isOutputEmitter(emitter)) {
                    continue;
                }

                const subscription = emitter.subscribe(($event: unknown): void => {
                    try {
                        const expr = outputs[outputName];
                        const viewModelValue = this.getViewModelValue();
                        // Output handlers always have an event context, even when the
                        // emitted payload is `null`/`undefined` (e.g. `EventEmitter<void>`).
                        const result: unknown = typeof expr === 'string'
                            ? this.evaluateExpression(expr, viewModelValue, $event, true)
                            : expr;

                        if (typeof result === 'function') {
                            (result as Function).call(viewModelValue, $event);
                        }
                    } catch (error) {
                        logError('Error handling output.', error);
                    }
                });

                if (subscription && typeof subscription.unsubscribe === 'function') {
                    this._outputsSubscriptions.push(subscription);
                }
            }
        }
    }

    private isOutputEmitter(value: unknown): value is { subscribe(callback: (event: unknown) => void): { unsubscribe(): void } | void } {
        if (value == null) {
            return false;
        }
        const emitter = value as Record<string, unknown>;
        return typeof emitter['subscribe'] === 'function' && typeof emitter['emit'] === 'function';
    }

    private handleOutputsIfChanged(): void {
        const outputs = this.configuration()?.outputs;
        const current = this._currentOutputsConfig;
        
        // Check if outputs changed
        if (!outputs && !current) {
            return;
        }
        if (!outputs || !current) {
            this.handleOutputs();
            return;
        }
        
        const currentKeys = Object.keys(current).sort();
        const newKeys = Object.keys(outputs).sort();
        if (currentKeys.length !== newKeys.length) {
            this.handleOutputs();
            return;
        }
        for (let i = 0; i < currentKeys.length; i++) {
            if (currentKeys[i] !== newKeys[i] || current[currentKeys[i]] !== outputs[newKeys[i]]) {
                this.handleOutputs();
                return;
            }
        }
    }

    /**
     * Updates specified input names to new values and resets inputs that were
     * removed from the configuration.
     */
    private setInputs(): void {
        if (!this._componentRef) {
            return;
        }

        const inputs = this.configuration()?.inputs;
        const currentNames = inputs && typeof inputs === 'object' ? Object.keys(inputs) : [];

        for (const inputName of Array.from(this._appliedInputs)) {
            if (!currentNames.includes(inputName)) {
                try {
                    this._componentRef.setInput(inputName, undefined);
                } catch (error) {
                    logError(`Error resetting dynamic input "${inputName}".`, error);
                }
                this._appliedInputs.delete(inputName);
            }
        }

        if (!inputs || typeof inputs !== 'object') {
            return;
        }

        for (const inputName of currentNames) {
            try {
                // Updates a specified input name to a new value.
                this._componentRef.setInput(inputName, this.evaluateExpression(inputs[inputName], this.getViewModelValue()));
                this._appliedInputs.add(inputName);
            } catch (error) {
                logError(`Error setting dynamic input "${inputName}".`, error);
            }
        }
    }

    /**
     * Evaluates an expression with a small, allowlisted interpreter. No `eval`,
     * `Function` or other string-to-code primitive is used.
     * @param value The expression or literal value.
     * @param viewModelValue The resolved view model value.
     * @param eventParam The event payload.
     * @param hasEventContext Whether an event is currently being handled. This
     *        distinguishes "no event" from an output that emitted `null`/`undefined`.
     * @returns Evaluated expression, `undefined` when the expression is rejected,
     *          or the original value when it is a literal/unresolved expression.
     */
    private evaluateExpression(value: unknown, viewModelValue?: unknown, eventParam?: unknown, hasEventContext = false): unknown {
        if (typeof value !== 'string') {
            return value;
        }

        const hasVm = VM_EXPRESSION_PATTERN.test(value);
        const hasEvent = EVENT_EXPRESSION_PATTERN.test(value);

        if (!hasVm && !hasEvent) {
            return value;
        }

        if (hasVm && viewModelValue == null) {
            return value;
        }

        if (hasEvent && !hasEventContext) {
            return value;
        }

        try {
            const policy = this.expressionPolicy() ?? {};
            const allowedMethods: (string | FGDynamicAllowedMethod)[] = Array.isArray(policy.allowedMethods)
                ? [...policy.allowedMethods]
                : [];

            // Expose the view model as a callable (`$vm()`). The ModelSignal
            // helpers are only attached when the host opts into mutation.
            const $vm: any = (): unknown => this.getViewModelValue();

            if (policy.allowViewModelMutation === true) {
                $vm.set = (nextValue: unknown): void => {
                    this.viewModel.set(nextValue);
                };
                $vm.update = (updateFn: (current: unknown) => unknown): void => {
                    this.viewModel.update(updateFn);
                };
                allowedMethods.push({ name: 'set', on: $vm });
                allowedMethods.push({ name: 'update', on: $vm });
            }

            return evaluateSafeExpression(value, {
                $vm,
                $event: eventParam,
                $ev: eventParam
            }, {
                allowCustomMethods: policy.allowCustomMethods === true,
                allowedMethods
            });
        } catch {
            logWarning('Expression could not be evaluated safely and was ignored.');
            return undefined;
        }
    }

    private getViewModelValue(): unknown {
        const model = this.viewModel;
        return typeof model === 'function' ? (model as () => unknown)() : model;
    }

    /**
     * Cleans up every dynamically created resource: subscriptions, form control, value accessor directive and component reference.
     * Used both on component type change and on destroy.
     */
    private cleanup(): void {
        // Disposes the resources held by the output subscriptions.
        if (this._outputsSubscriptions) {
            this._outputsSubscriptions.forEach((s: { unsubscribe(): void }): void => {
                try {
                    s.unsubscribe();
                } catch (e) {
                    // Ignore
                }
            });
        }

        this._outputsSubscriptions = [];
        this._currentOutputsConfig = undefined;

        this._form.release();
        this._attributes.reset();
        this._appliedInputs.clear();

        // Destroys the component instance and all of the data structures associated with it.
        if (this._componentRef) {
            try {
                this._componentRef.destroy();
            } catch (e) {
                // Ignore
            }
        }

        this._componentRef = undefined;
    }

    /**
     * A callback method that performs custom clean-up, invoked immediately before a directive, pipe, or service instance is destroyed.
     */
	ngOnDestroy(): void {
        this._destroyed = true;
        this._ngOnChangesCounter++;
        this.cleanup();
	}
}
