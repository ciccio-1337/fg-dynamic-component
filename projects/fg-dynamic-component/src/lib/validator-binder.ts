import { ComponentRef } from '@angular/core';
import { AbstractControl, FormControl, NG_VALIDATORS, ValidationErrors, Validator, ValidatorFn, Validators } from '@angular/forms';
import type { IFGDynamicItem } from './fg-dynamic.component';
import { logError, logWarning } from './logging';
import { MAX_PATTERN_LENGTH, isUnsafeRegex, maxPatternInputLength } from './pattern-safety';
import { isUnresolvedExpression, toBoolean, toNumber } from './values';

export interface IFGValidatorHost {
    configuration(): IFGDynamicItem;
    componentRef(): ComponentRef<unknown> | undefined;
    viewModel(): unknown;
    evaluate(value: unknown, viewModel?: unknown): unknown;
}

/** Manages the validators added to one form control. */
export class FGValidatorBinder {
    constructor(private readonly host: IFGValidatorHost) {}

    /**
     * Add synchronous validators to this control.
     */
    apply(control: FormControl): void {
        const attributes = this.host.configuration()?.attributes;
        // Always remove previously managed validators, even when the current
        // configuration has no validator-bearing attributes.
        if (this._managedValidatorFns.length > 0) {
            try {
                control.removeValidators(this._managedValidatorFns);
            } catch (error) {
                logError('Error removing managed validators.', error);
            }
            
            this._managedValidatorFns = [];
            
            try {
                control.updateValueAndValidity({
                    emitEvent: false
                });
            } catch (error) {
                logError('Error updating form control validity.', error);
            }
        }

        if (attributes && Object.keys(attributes).length > 0 && this.host.componentRef()?.location?.nativeElement) {
            const validators: ValidatorFn[] = [];
            // Validator that requires the control's value to be greater than or equal to the provided number.
            if (Object.hasOwn(attributes, 'min')) {
                const { value: rawMin, unresolved } = this.evaluateAttribute(attributes, 'min');
                const min = toNumber(rawMin);
                if (!unresolved && min !== undefined) {
                    validators.push(Validators.min(min));
                }
            }

            // Validator that requires the control's value to be less than or equal to the provided number.
            if (Object.hasOwn(attributes, 'max')) {
                const { value: rawMax, unresolved } = this.evaluateAttribute(attributes, 'max');
                const max = toNumber(rawMax);
                if (!unresolved && max !== undefined) {
                    validators.push(Validators.max(max));
                }
            }

            // Validator that requires the control have a non-empty value.
            if (Object.hasOwn(attributes, 'required')) {
                const { value: required, unresolved } = this.evaluateAttribute(attributes, 'required');
                if (!unresolved && toBoolean(required)) {
                    validators.push(Validators.required);
                }
            }

            // Validator that requires the control's value pass an email validation test.
            if (Object.hasOwn(attributes, 'email')) {
                const { value: email, unresolved } = this.evaluateAttribute(attributes, 'email');
                if (!unresolved && toBoolean(email)) {
                    validators.push(Validators.email);
                }
            }

            // Validator that requires the length of the control's value to be less than or equal to the provided maximum length.
            if (Object.hasOwn(attributes, 'maxlength')) {
                const { value: raw, unresolved } = this.evaluateAttribute(attributes, 'maxlength');
                const maxLength = toNumber(raw);
                if (!unresolved && maxLength !== undefined && maxLength >= 0) {
                    validators.push(Validators.maxLength(maxLength));
                }
            }

            // Validator that requires the length of the control's value to be greater than or equal to the provided minimum length.
            if (Object.hasOwn(attributes, 'minlength')) {
                const { value: raw, unresolved } = this.evaluateAttribute(attributes, 'minlength');
                const minLength = toNumber(raw);
                if (!unresolved && minLength !== undefined && minLength >= 0) {
                    validators.push(Validators.minLength(minLength));
                }
            }

            // Validator that requires the control's value to match a regex pattern.
            // Configuration patterns are untrusted: cap their size and reject
            // nested quantifiers that can trigger catastrophic backtracking.
            if (Object.hasOwn(attributes, 'pattern')) {
                const { value: pattern, unresolved } = this.evaluateAttribute(attributes, 'pattern');
                const patternValidator = unresolved ? null : this.createPatternValidator(pattern);
                if (patternValidator) {
                    validators.push(patternValidator);
                }
            }

            // Track and add the newly built managed validators.
            if (validators.length > 0) {
                this._managedValidatorFns = validators;
                try {
                    control.addValidators(this._managedValidatorFns);
                } catch (error) {
                    logError('Error adding managed validators.', error);
                }
            } else {
                this._managedValidatorFns = [];
            }
            // Recalculates the value and validation status of the control whenever the
            // managed validator set changes (including when it becomes empty).
            try {
                control.updateValueAndValidity({
                    emitEvent: false
                });
            } catch (error) {
                logError('Error updating form control validity.', error);
            }
        } else {
            this._managedValidatorFns = [];
        }
    }

    /**
     * Builds a defensive `pattern` validator. Invalid, oversized or potentially
     * catastrophic regular expressions are ignored instead of blocking the UI.
     */
    private createPatternValidator(pattern: unknown): ValidatorFn | null {
        let regex: RegExp;

        if (typeof pattern === 'string') {
            if (pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) {
                logWarning('Pattern validator was ignored because its source is empty or too long.');
                return null;
            }
            if (isUnsafeRegex(pattern)) {
                logWarning('Pattern validator was ignored because the expression is potentially unsafe.');
                return null;
            }

            try {
                const anchored = (pattern.startsWith('^') ? '' : '^') + pattern + (pattern.endsWith('$') ? '' : '$');
                regex = new RegExp(anchored);
            } catch (error) {
                logError('Pattern validator was ignored because the expression is invalid.', error);
                return null;
            }
        } else if (pattern instanceof RegExp) {
            if (pattern.source.length > MAX_PATTERN_LENGTH || isUnsafeRegex(pattern.source)) {
                logWarning('Pattern validator was ignored because the expression is potentially unsafe.');
                return null;
            }
            try {
                // Global/sticky regexes mutate `lastIndex` on every `test()` call,
                // which makes validation stateful. Clone without `g`/`y`.
                regex = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''));
            } catch (error) {
                logError('Pattern validator was ignored because the expression is invalid.', error);
                return null;
            }
        } else {
            return null;
        }

        const maxInputLength = maxPatternInputLength(regex.source);
        if (maxInputLength === 0) {
            logWarning('Pattern validator input was limited to empty values because it has too many quantifiers.');
        }

        const baseValidator = Validators.pattern(regex);

        return (control: AbstractControl): ValidationErrors | null => {
            const value = control.value;

            if (value == null) {
                return baseValidator(control);
            }
            if (typeof value !== 'string' && typeof value !== 'number') {
                return { pattern: { requiredPattern: regex.toString() } };
            }
            if (typeof value === 'string' && value.length > maxInputLength) {
                return { pattern: { requiredPattern: regex.toString() } };
            }

            return baseValidator(control);
        };
    }

    /**
     * Evaluates a configured attribute value and reports whether it is an
     * expression that could not be evaluated because its context was missing.
     */
    private evaluateAttribute(attributes: Record<string, unknown>, name: string): { value: unknown; unresolved: boolean } {
        const raw = attributes[name];
        const value = this.host.evaluate(raw, this.host.viewModel());
        return { value, unresolved: isUnresolvedExpression(raw, value) };
    }

    /** Adds the validators the dynamic component provides on itself. */
    attachComponentValidators(control: FormControl): void {
        const validators = this.host.componentRef()?.injector.get<(Validator | ValidatorFn)[] | null>(
            NG_VALIDATORS, null, { self: true, optional: true });
        if (!Array.isArray(validators)) {
            return;
        }

        this._componentValidatorFns = validators.map((validator: Validator | ValidatorFn): ValidatorFn => {
            if (typeof validator === 'function') {
                return validator;
            }
            validator.registerOnValidatorChange?.((): void => control.updateValueAndValidity());
            return (c: AbstractControl): ValidationErrors | null => validator.validate(c);
        });
        control.addValidators(this._componentValidatorFns);
        control.updateValueAndValidity({ emitEvent: false });
    }

    private _managedValidatorFns: ValidatorFn[] = [];

    /** Validators provided by the dynamic component through `NG_VALIDATORS`. */
    private _componentValidatorFns: ValidatorFn[] = [];

    /** Removes every validator this binder added to the control. */
    release(control: FormControl | undefined): void {
        const added = [...this._managedValidatorFns, ...this._componentValidatorFns];
        if (control && added.length > 0) {
            try {
                control.removeValidators(added);
                control.updateValueAndValidity({ emitEvent: false });
            } catch (error) {
                logError('Error removing managed validators.', error);
            }
        }
        this._managedValidatorFns = [];
        this._componentValidatorFns = [];
    }
}
