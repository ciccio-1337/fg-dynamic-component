import { FGFormTree } from './form-tree';
import { FGValidatorBinder } from './validator-binder';
import { ChangeDetectorRef, ComponentRef, InputSignal, ModelSignal } from '@angular/core';
import { AbstractControl, FormControl, FormControlDirective, FormGroup, NG_VALUE_ACCESSOR, ControlValueAccessor } from '@angular/forms';
import { Subscription } from 'rxjs';
import type { IFGDynamicFormPolicy, IFGDynamicItem } from './fg-dynamic.component';
import { logError, logWarning } from './logging';
import { cloneAlongPathForMutation, getModelPropertyValue, isMutableContainer, setModelPropertyValue, valuesEqual } from './model-access';
import { parsePath } from './model-path';
import { isUnresolvedExpression, toBoolean } from './values';

/** Distinguishes a missing view-model path from a stored `null`/`undefined`. */
const MISSING_FORM_VALUE = Symbol('missing-form-value');

/** Existing control that blocked a form wiring attempt. */
interface IFGWireBlocker {
    /** Segments that lead from the root `FormGroup` to the blocking control. */
    path: string[];
    /** Identity of the blocking control, so a replacement can be detected. */
    control: AbstractControl;
}

export interface IFGFormHost {
    configuration: InputSignal<IFGDynamicItem>;
    formGroup: InputSignal<FormGroup>;
    formControlPolicy: InputSignal<IFGDynamicFormPolicy>;
    viewModel: ModelSignal<unknown>;
    changeDetectorRef: ChangeDetectorRef;
    componentRef(): ComponentRef<unknown> | undefined;
    /** Destroys the rendered component so it can be wired again. */
    recreate(): void;
    evaluate(value: unknown, viewModel?: unknown): unknown;
}

/** Owns the reactive-forms wiring of one dynamic component. */
export class FGFormBinder {
    _formControl?: FormControl;
    private _formControlDirective?: FormControlDirective;
    private _formControlSubscription?: Subscription;
    private _blockerChangeSubscription?: Subscription;
    /** Group that literally contains the current control (may be a nested group). */
    private _formControlContainer?: FormGroup;
    /** Literal key of the control inside `_formControlContainer`. */
    private _formControlKey?: string;
    /** True only when this component created (and may therefore remove) the control. */
    private _ownsFormControl = false;
    /** Form wiring currently attached to the rendered component, used to detect rebinds. */
    private _wiredFormGroup?: FormGroup;
    private _wiredControlName?: string;
    /** `allowExistingControls` value used for the active wiring. */
    private _wiredAllowExistingControls?: boolean;
    /** Existing control that blocked the last wiring attempt, if any. */
    _wiredBlocker?: IFGWireBlocker;
    /** Last value written to the control, used to avoid feedback loops when syncing the model. */
    private _hasSyncedControlValue = false;
    private _lastSyncedControlValue: unknown;
    /** Disabled state managed by this component, so it can be restored when `disabled` disappears. */
    private _disabledManaged = false;
    private _disabledBeforeManagement?: boolean;

    private readonly _tree = new FGFormTree(() => this.host.formControlPolicy());
    private readonly _validators: FGValidatorBinder;

    constructor(private readonly host: IFGFormHost) {
        this._validators = new FGValidatorBinder({
            configuration: () => host.configuration(),
            componentRef: () => host.componentRef(),
            viewModel: () => host.viewModel(),
            evaluate: (value, viewModel) => host.evaluate(value, viewModel)
        });
    }

    setFormControlValidators(): void {
        if (this._formControl) {
            this._validators.apply(this._formControl);
        }
    }

    get formControl(): FormControl | undefined { return this._formControl; }
    get hasBlocker(): boolean { return this._wiredBlocker !== undefined; }

    /** Creates the directive the dynamic component injects as `NgControl`. */
    createDirective(): FormControlDirective {
        return this._formControlDirective = new FormControlDirective(null, null, null, null);
    }

    /** Detaches the control and restores whatever the binder changed. */
    release(): void {
        // Disposes the resources held by the form control subscription.
        if (this._formControlSubscription) {
            try {
                this._formControlSubscription.unsubscribe();
            } catch (e) {
                // Ignore
            }
        }

        this._formControlSubscription = undefined;

        this._validators.release(this._formControl);

        // Restore the disabled state of reused controls before detaching.
        this.restoreManagedDisabledState();

        // A callback method that performs custom clean-up, invoked immediately before a directive, pipe, or service instance is destroyed.
        if (this._formControlDirective) {
            try {
                this._formControlDirective.ngOnDestroy();
            } catch (e) {
                // Ignore
            }
        }

        this._formControlDirective = undefined;

        // Remove the managed control from the exact group/key it was wired to.
        // Only owned controls are removed; pre-existing controls are left intact.
        if (this._ownsFormControl && this._formControl && this._formControlContainer && this._formControlKey) {
            try {
                if (this._tree.getLiteralControl(this._formControlContainer, this._formControlKey) === this._formControl) {
                    this._formControlContainer.removeControl(this._formControlKey);
                }
            } catch (e) {
                // Ignore
            }
        }

        // Remove intermediate groups created for dotted names, deepest first,
        // but only if they are still empty and still attached to the parent.
        this._tree.clear();
        this._formControl = undefined;
        this._formControlContainer = undefined;
        this._formControlKey = undefined;
        this._ownsFormControl = false;
        this._disabledManaged = false;
        this._disabledBeforeManagement = undefined;
        this._wiredFormGroup = undefined;
        this._wiredControlName = undefined;
        this._wiredAllowExistingControls = undefined;
        this._wiredBlocker = undefined;
        this.clearBlockerWatcher();
        this._hasSyncedControlValue = false;
        this._lastSyncedControlValue = undefined;
    }

    private get configuration() { return this.host.configuration; }
    private get formGroup() { return this.host.formGroup; }
    private get formControlPolicy() { return this.host.formControlPolicy; }
    private get viewModel() { return this.host.viewModel; }
    private get _componentRef() { return this.host.componentRef(); }
    private get _changeDetectorRef() { return this.host.changeDetectorRef; }
    private getViewModelValue(): unknown { return this.host.viewModel(); }
    private evaluateExpression(value: unknown, viewModel?: unknown): unknown { return this.host.evaluate(value, viewModel); }

    /**
     * Evaluates the configured `attributes.name` into a safe control path.
     * Returns `undefined` when the view model or name is not available yet, so
     * the wiring is retried on the next change.
     */
    resolveFormControlName(): string | undefined {
        const attributes = this.configuration()?.attributes;
        if (!attributes || !Object.hasOwn(attributes, 'name')) {
            return undefined;
        }

        const nameAttr = attributes['name'];
        if (nameAttr == null) {
            return undefined;
        }

        const viewModelValue = this.getViewModelValue();
        if (viewModelValue == null) {
            return undefined;
        }

        const name = this.evaluateExpression(nameAttr, viewModelValue);
        if (typeof name !== 'string' || name.length === 0) {
            return undefined;
        }

        if (isUnresolvedExpression(nameAttr, name)) {
            logWarning('Unresolved form control name was ignored.');
            return undefined;
        }

        if (parsePath(name) === null) {
            logWarning('Unsafe form control name was ignored.');
            return undefined;
        }

        const allowedNames = this.formControlPolicy()?.allowedControlNames;
        if (allowedNames !== undefined && (!Array.isArray(allowedNames) || !allowedNames.includes(name))) {
            logWarning('Form control name was rejected by formControlPolicy.');
            return undefined;
        }

        return name;
    }

    /**
     * Recreates the dynamic component when the `formGroup`, the evaluated
     * control name or the availability of the view model changed, or when the
     * control/group that blocked a previous wiring attempt was replaced.
     */
    rewireFormIfNeeded(): void {
        if (!this._componentRef) {
            return;
        }

        const formGroup = this.formGroup();
        const controlName = this.resolveFormControlName();
        const desiredGroup = formGroup && controlName ? formGroup : undefined;

        const allowExistingControls = this.formControlPolicy()?.allowExistingControls === true;
        const policyChanged = desiredGroup !== undefined
            && this._wiredAllowExistingControls !== allowExistingControls;

        // A rejected wiring is retried once the control or group that blocked
        // it is removed/replaced. The recorded blocker is compared by identity,
        // so an unchanged blocker keeps the component stable (no recreate loop).
        const blockerCleared = this.isWiringBlockerCleared(desiredGroup);

        if (this._wiredFormGroup !== desiredGroup || this._wiredControlName !== controlName || policyChanged || blockerCleared) {
            this.host.recreate();
        }
    }

    /** True when the control/group that blocked the last wiring attempt is gone or replaced. */
    isWiringBlockerCleared(desiredGroup: FormGroup | undefined): boolean {
        return desiredGroup !== undefined
            && this._formControl === undefined
            && this._wiredBlocker !== undefined
            && this._tree.getExistingControl(desiredGroup, this._wiredBlocker.path) !== this._wiredBlocker.control;
    }

    /** Marks the component dirty when the FormGroup that blocked wiring changes. */
    private watchBlockerChanges(formGroup: FormGroup): void {
        this.clearBlockerWatcher();
        this._blockerChangeSubscription = formGroup.valueChanges.subscribe((): void => {
            this._changeDetectorRef.markForCheck();
        });
    }

    private clearBlockerWatcher(): void {
        if (this._blockerChangeSubscription) {
            try {
                this._blockerChangeSubscription.unsubscribe();
            } catch (e) {
                // Ignore
            }
        }
        this._blockerChangeSubscription = undefined;
    }

    /**
     * Constructs (or reuses) the form control and attaches it to the rendered
     * component. Dotted names are represented as nested `FormGroup`s so that
     * `formGroup.get('data.firstName')` works; bracket segments may still
     * contain literal dots and are looked up directly in `controls`.
     */
    wireFormControl(): void {
        const formGroup = this.formGroup();
        const name = this.resolveFormControlName();

        if (!formGroup || !name) {
            this._wiredFormGroup = undefined;
            this._wiredControlName = undefined;
            this._wiredAllowExistingControls = undefined;
            this._wiredBlocker = undefined;
            this.clearBlockerWatcher();
            return;
        }

        const path = parsePath(name);
        if (!path) {
            this.recordRejectedWiring(formGroup, name);
            return;
        }

        const ensured = this._tree.ensureFormGroupPath(formGroup, path.slice(0, -1));
        if (!ensured) {
            this._tree.pruneCreatedFormGroups();
            this.recordRejectedWiring(formGroup, name);
            return;
        }
        if ('blocker' in ensured) {
            this.recordRejectedWiring(
                formGroup,
                name,
                path.slice(0, ensured.segmentIndex + 1),
                ensured.blocker
            );
            return;
        }

        const parent = ensured.group;
        const key = path[path.length - 1];
        const existing = this._tree.getLiteralControl(parent, key);

        if (existing) {
            if (this.formControlPolicy()?.allowExistingControls !== true) {
                logWarning('A form control with the requested name already exists; reuse is disabled by formControlPolicy.');
                this._tree.pruneCreatedFormGroups();
                this.recordRejectedWiring(formGroup, name, path, existing);
                return;
            }

            if (!(existing instanceof FormControl)) {
                logWarning('A form control with the requested name already exists and is not a FormControl.');
                this._tree.pruneCreatedFormGroups();
                this.recordRejectedWiring(formGroup, name, path, existing);
                return;
            }

            logWarning('A form control with the requested name already exists; reusing it.');
            this._formControl = existing;
            this._ownsFormControl = false;
        } else {
            // Construct a FormControl with an initial value.
            const control = new FormControl(getModelPropertyValue(this.getViewModelValue(), name, null));

            try {
                // Add the control using the literal final path segment.
                parent.addControl(key, control);
                this._formControl = control;
                this._ownsFormControl = true;
            } catch (error) {
                logError('Error adding form control.', error);
                this._tree.pruneCreatedFormGroups();
                this.recordRejectedWiring(formGroup, name);
                return;
            }
        }

        this._formControlContainer = parent;
        this._formControlKey = key;
        this._wiredFormGroup = formGroup;
        this._wiredControlName = name;
        this._wiredAllowExistingControls = this.formControlPolicy()?.allowExistingControls === true;
        this._wiredBlocker = undefined;
        this.clearBlockerWatcher();
        this._disabledBeforeManagement = this._formControl.disabled;
        this._lastSyncedControlValue = this._formControl.value;
        this._hasSyncedControlValue = true;

        // Synchronizes a standalone FormControl instance to a form control element.
        this.attachFormControlDirective();
        this._validators.attachComponentValidators(this._formControl);
        this.bindFormControlValueChanges(name);
    }

    /**
     * Records a rejected wiring attempt. Without this, `rewireFormIfNeeded()`
     * would see a mismatch on every change and destroy/recreate the component
     * even though the same bind will be rejected again.
     *
     * When the rejection is caused by an existing control or nested group, the
     * blocker is recorded too, so the wiring is retried once that exact control
     * is replaced or removed.
     */
    private recordRejectedWiring(
        formGroup: FormGroup,
        name: string,
        blockerPath?: string[],
        blockerControl?: AbstractControl
    ): void {
        this._wiredFormGroup = formGroup;
        this._wiredControlName = name;
        this._wiredAllowExistingControls = this.formControlPolicy()?.allowExistingControls === true;
        this._wiredBlocker = blockerPath && blockerControl
            ? { path: blockerPath, control: blockerControl }
            : undefined;
        if (this._wiredBlocker) {
            this.watchBlockerChanges(formGroup);
        } else {
            this.clearBlockerWatcher();
        }
    }

    /**
     * Keeps the view model in sync with the control value. Used for both newly
     * created and reused controls.
     */
    private bindFormControlValueChanges(name: string): void {
        if (this._formControlSubscription) {
            try {
                this._formControlSubscription.unsubscribe();
            } catch (e) {
                // Ignore
            }
        }

        this._formControlSubscription = this._formControl.valueChanges.subscribe((value: unknown): void => {
            const currentModel = this.getViewModelValue();
            if (currentModel == null) {
                return;
            }

            // Clone only the containers along the path so sibling subtrees are
            // shared and the update stays O(path) instead of O(view model).
            const path = parsePath(name);
            if (!path) {
                return;
            }
            const allowClassInstances = this.formControlPolicy()?.allowClassInstances === true;
            if (!isMutableContainer(currentModel, allowClassInstances)) {
                logWarning('The view model is not a writable container: form values are not written back to it.');
                return;
            }
            const viewModel = cloneAlongPathForMutation(currentModel, path, allowClassInstances);
            // Sets the value at path of object.
            const written = setModelPropertyValue(viewModel, path, value, allowClassInstances);
            if (!written) {
                logWarning('The form value could not be written to the view model.');
                return;
            }

            this._lastSyncedControlValue = value;
            this._hasSyncedControlValue = true;

            // Directly set the signal to a new value, and notify any dependents.
            try {
                this.viewModel.set(viewModel);
                // Ensure the dynamically created view (and its value accessor)
                // is checked even though the host uses OnPush.
                if (this._componentRef?.changeDetectorRef) {
                    this._componentRef.changeDetectorRef.markForCheck();
                }
            } catch (error) {
                logError('Error updating view model.', error);
            }
        });
    }

    /**
     * Reflects external view-model changes into the control. Values written by
     * the control itself are skipped to avoid clobbering user input.
     */
    syncFormControlFromViewModel(): void {
        if (!this._formControl || !this._hasSyncedControlValue) {
            return;
        }

        const name = this._wiredControlName;
        const model = this.getViewModelValue();
        if (!name || model == null) {
            return;
        }

        const path = parsePath(name);
        if (!path) {
            return;
        }

        const nextValue = getModelPropertyValue(model, path, MISSING_FORM_VALUE, true);
        if (nextValue === MISSING_FORM_VALUE || valuesEqual(nextValue, this._lastSyncedControlValue)) {
            return;
        }

        try {
            this._formControl.setValue(nextValue, { emitEvent: false });
            this._lastSyncedControlValue = nextValue;
        } catch (error) {
            logError('Error synchronizing the form control with the view model.', error);
        }
    }

    private setControlDisabled(disabled: boolean): void {
        if (!this._formControl) {
            return;
        }

        try {
            if (disabled && this._formControl.enabled) {
                this._formControl.disable({
                    emitEvent: false
                });
            } else if (!disabled && this._formControl.disabled) {
                this._formControl.enable({
                    emitEvent: false
                });
            }
        } catch (error) {
            logError('Error updating form control status.', error);
        }
    }

    /**
     * Restores the disabled state a control had before this component managed
     * it (important for pre-existing/reused controls and removed `disabled` keys).
     */
    private restoreManagedDisabledState(): void {
        if (!this._formControl || !this._disabledManaged) {
            return;
        }

        this.setControlDisabled(this._disabledBeforeManagement === true);
        this._disabledManaged = false;
        this._disabledBeforeManagement = undefined;
    }

    /**
     * Disables/enables the control, normalizing boolean-ish values, and restores
     * the previous state when the `disabled` key is removed.
     */
    setFormControlStatus(): void {
        if (!this._formControl) {
            return;
        }

        const attributes = this.configuration()?.attributes;

        if (!attributes || !Object.hasOwn(attributes, 'disabled')) {
            this.restoreManagedDisabledState();
            return;
        }

        const disabledAttr = attributes['disabled'];
        const evaluated = this.evaluateExpression(disabledAttr, this.getViewModelValue());

        // Do not treat an unevaluated `$vm`/`$event` expression as `true`.
        // Restore the pre-management state instead of keeping a stale one.
        if (isUnresolvedExpression(disabledAttr, evaluated)) {
            this.restoreManagedDisabledState();
            return;
        }

        const shouldDisable = toBoolean(evaluated);

        if (!this._disabledManaged) {
            this._disabledBeforeManagement = this._formControl.disabled;
            this._disabledManaged = true;
        }

        this.setControlDisabled(shouldDisable);
    }

    /**
     * Synchronizes a standalone FormControl instance to a form control element.
     */
    private attachFormControlDirective(): void {
        if (this._formControlDirective && this._componentRef?.injector && this._formControl) {
            try {
                const valueAccessors: ControlValueAccessor[] | null = this._componentRef.injector.get<ControlValueAccessor[] | null>(NG_VALUE_ACCESSOR, null);
                const valueAccessor = Array.isArray(valueAccessors) && valueAccessors.length > 0 ? valueAccessors[0] : null;

                if (!valueAccessor) {
                    logWarning('The dynamic component does not provide an NG_VALUE_ACCESSOR; the form control will not be bound to its view.');
                }

                // NOTE: `valueAccessor`/`form` and `ngOnChanges` are the public
                // surface Angular's `FormControlDirective` uses internally; this
                // keeps the standalone control attachable without a template.
                this._formControlDirective.valueAccessor = valueAccessor;
                this._formControlDirective.form = this._formControl;

                // A callback method that is invoked immediately after the default change detector has checked data-bound properties if at least one has changed, and before the view and content children are checked.
                this._formControlDirective.ngOnChanges({
                    form: {
                        firstChange: true,
                        currentValue: this._formControl,
                        previousValue: undefined,
                        isFirstChange: (): true => true
                    }
                });
            } catch (error) {
                logError('Error attaching form control directive.', error);
            }
        }
    }
}
