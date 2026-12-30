import { Renderer2 } from '@angular/core';
import type { IFGDynamicAttributePolicy, IFGDynamicItem } from './fg-dynamic.component';
import { logError, logWarning } from './logging';
import { isUnresolvedExpression, toBoolean } from './values';

const MAX_ATTRIBUTE_NAME_LENGTH = 128;

const MAX_ATTRIBUTE_VALUE_LENGTH = 8192;

const ALLOWED_ATTRIBUTES: ReadonlySet<string> = new Set([
    'class', 'id', 'name', 'role', 'title', 'tabindex', 'hidden', 'dir', 'lang',
    'disabled', 'readonly', 'required', 'placeholder', 'autocomplete', 'spellcheck',
    'min', 'max', 'minlength', 'maxlength', 'pattern', 'email', 'step',
    'multiple', 'checked', 'selected', 'for', 'href', 'src'
]);

const URL_ATTRIBUTES: ReadonlySet<string> = new Set(['href', 'src']);

/** Attributes disabled by `attributePolicy.strict` for untrusted configurations. */
const STRICT_DISALLOWED_ATTRIBUTES: ReadonlySet<string> = new Set(['id', 'class', 'for', 'href', 'src']);

/**
 * HTML boolean attributes: presence means `true`, so a false/absent value must
 * remove the attribute instead of writing `"false"`.
 */
const BOOLEAN_ATTRIBUTES: ReadonlySet<string> = new Set([
    'hidden', 'disabled', 'readonly', 'required', 'checked', 'selected', 'multiple'
]);

export interface IFGAttributeHost {
    renderer: Renderer2;
    element(): Element | undefined;
    configuration(): IFGDynamicItem;
    attributePolicy(): IFGDynamicAttributePolicy;
    viewModel(): unknown;
    evaluate(value: unknown, viewModel?: unknown): unknown;
}

/** Applies the allowlisted configuration attributes to the dynamic element. */
export class FGAttributeBinder {
    constructor(private readonly host: IFGAttributeHost) {}

    /** Forgets the applied attributes when the element is destroyed. */
    reset(): void {
        this._appliedAttributes.clear();
    }

    private isAllowedAttribute(name: string): boolean {
        if (typeof name !== 'string' || name.length === 0 || name.length > MAX_ATTRIBUTE_NAME_LENGTH) {
            return false;
        }

        const lower = name.toLowerCase();

        if (lower.startsWith('on')) {
            return false;
        }

        // Reject namespaces, whitespace and other non-standard attribute names.
        if (!/^[a-z][a-z0-9_.-]*$/i.test(name)) {
            return false;
        }

        if (this.host.attributePolicy()?.strict === true && STRICT_DISALLOWED_ATTRIBUTES.has(lower)) {
            return false;
        }

        if (lower.startsWith('data-') || lower.startsWith('aria-')) {
            return true;
        }

        return ALLOWED_ATTRIBUTES.has(lower);
    }

    private isPrimitiveAttributeValue(value: unknown): boolean {
        if (value == null) {
            return true;
        }
        const type = typeof value;
        return type === 'string' || type === 'number' || type === 'boolean' || type === 'bigint';
    }

    /**
     * Returns `undefined` to skip the attribute entirely, `null` to remove it,
     * or a safe string value.
     */
    private attributeValueToString(value: unknown): string | null | undefined {
        if (value == null) {
            return null;
        }

        if (!this.isPrimitiveAttributeValue(value)) {
            logWarning('Non-primitive attribute values are ignored.');
            return undefined;
        }

        const stringValue = String(value);

        if (stringValue.length > MAX_ATTRIBUTE_VALUE_LENGTH) {
            logWarning('Attribute value is too long and was ignored.');
            return undefined;
        }

        return stringValue;
    }

    private isSafeUrl(value: string): boolean {
        // Browsers ignore control characters and whitespace inside URL schemes.
        const normalized = value.replace(/[\u0000-\u0020\u007f]/g, '');
        // For special schemes the URL parser treats backslashes like slashes,
        // so `\\evil.example` and `/\evil.example` are protocol-relative.
        const authorityNormalized = normalized.replace(/\\/g, '/').toLowerCase();

        if (authorityNormalized.length === 0) {
            return true;
        }

        // Protocol-relative URLs inherit the page scheme but can target any
        // origin, so they require the same opt-in as absolute external URLs.
        if (authorityNormalized.startsWith('//')) {
            return this.allowsExternalUrls();
        }

        const scheme = /^([a-z][a-z0-9+.-]*):/.exec(authorityNormalized);

        if (!scheme) {
            // Relative URL, fragment or query string.
            return true;
        }

        if (scheme[1] === 'mailto' || scheme[1] === 'tel') {
            return true;
        }

        if (scheme[1] !== 'http' && scheme[1] !== 'https') {
            return false;
        }

        return this.allowsExternalUrls() || this.isSameOriginUrl(value);
    }

    private allowsExternalUrls(): boolean {
        return this.host.attributePolicy()?.allowExternalUrls === true;
    }

    /**
     * Resolves `value` against the document base URL and compares origins. In a
     * non-browser environment absolute URLs are treated as external.
     */
    private isSameOriginUrl(value: string): boolean {
        if (typeof document === 'undefined' || !document.baseURI) {
            return false;
        }
        try {
            return new URL(value, document.baseURI).origin === new URL(document.baseURI).origin;
        } catch {
            return false;
        }
    }

    /**
     * Set attribute values for an element in the DOM.
     *
     * Attribute names and values are validated: event handlers (`on*`),
     * namespaced attributes, `style`/`srcdoc`/`formaction` and unsafe URL
     * schemes are never applied. Non-primitive values are ignored so that
     * configuration data cannot invoke `toString()`/`toJSON()` hooks.
     *
     * Attributes removed from the configuration (or set to a false boolean /
     * `null`) are removed from the element.
     */
    apply(): void {
        const attributes = this.host.configuration()?.attributes;
        const element = this.host.element();

        if (!element) {
            return;
        }

        const currentNames = attributes && typeof attributes === 'object' ? Object.keys(attributes) : [];

        const removeAppliedAttribute = (attributeName: string): void => {
            if (this._appliedAttributes.has(attributeName)) {
                this.host.renderer.removeAttribute(element, attributeName);
                this._appliedAttributes.delete(attributeName);
            }
        };

        // Remove attributes that were applied previously but are now absent.
        for (const attributeName of Array.from(this._appliedAttributes)) {
            if (!currentNames.includes(attributeName) || !this.isAllowedAttribute(attributeName)) {
                this.host.renderer.removeAttribute(element, attributeName);
                this._appliedAttributes.delete(attributeName);
            }
        }

        if (!attributes || typeof attributes !== 'object') {
            return;
        }

        for (const attributeName of currentNames) {
            if (!this.isAllowedAttribute(attributeName)) {
                logWarning(`Attribute "${attributeName}" is not allowed and was skipped.`);
                continue;
            }

            try {
                const rawValue = attributes[attributeName];
                const value = this.host.evaluate(rawValue, this.host.viewModel());

                // An unresolved `$vm`/`$event` expression must not be written as
                // a literal attribute value (which would be truthy/visible).
                // Remove a value applied by an earlier configuration instead of
                // leaving it stale.
                if (isUnresolvedExpression(rawValue, value)) {
                    removeAppliedAttribute(attributeName);
                    continue;
                }

                const lower = attributeName.toLowerCase();

                if (BOOLEAN_ATTRIBUTES.has(lower)) {
                    if (!this.isPrimitiveAttributeValue(value)) {
                        logWarning('Non-primitive attribute values are ignored.');
                        this.host.renderer.removeAttribute(element, attributeName);
                        this._appliedAttributes.delete(attributeName);
                        continue;
                    }
                    if (!toBoolean(value)) {
                        this.host.renderer.removeAttribute(element, attributeName);
                        this._appliedAttributes.delete(attributeName);
                    } else if (element.getAttribute(attributeName) !== '') {
                        this.host.renderer.setAttribute(element, attributeName, '');
                        this._appliedAttributes.add(attributeName);
                    } else {
                        this._appliedAttributes.add(attributeName);
                    }
                    continue;
                }

                const stringValue = this.attributeValueToString(value);

                if (stringValue === undefined) {
                    removeAppliedAttribute(attributeName);
                    continue;
                }

                if (stringValue === null) {
                    this.host.renderer.removeAttribute(element, attributeName);
                    this._appliedAttributes.delete(attributeName);
                    continue;
                }

                if (URL_ATTRIBUTES.has(lower) && !this.isSafeUrl(stringValue)) {
                    logWarning(`Unsafe URL for attribute "${attributeName}" was ignored.`);
                    removeAppliedAttribute(attributeName);
                    continue;
                }

                // Returns element's first attribute whose qualified name is qualifiedName, and null if there is no such attribute otherwise.
                if (element.getAttribute(attributeName) !== stringValue) {
                    this.host.renderer.setAttribute(element, attributeName, stringValue);
                }
                this._appliedAttributes.add(attributeName);
            } catch (error) {
                logError(`Error setting dynamic attribute "${attributeName}".`, error);
                try {
                    removeAppliedAttribute(attributeName);
                } catch {
                    // Ignore cleanup errors during error handling.
                }
            }
        }
    }

    /** Attribute names currently applied to the dynamic element. */
    private readonly _appliedAttributes = new Set<string>();
}
