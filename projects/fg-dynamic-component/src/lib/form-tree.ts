import { AbstractControl, FormGroup } from '@angular/forms';
import type { IFGDynamicFormPolicy } from './fg-dynamic.component';
import { logError, logWarning } from './logging';

/** Outcome of resolving (and creating) the nested groups of a dotted name. */
export type FGWireGroupPath = { group: FormGroup } | { blocker: AbstractControl; segmentIndex: number };

/** Resolves controls and tracks the nested groups created for dotted names. */
export class FGFormTree {
    constructor(private readonly policy: () => IFGDynamicFormPolicy) {}

    /**
     * Resolves an existing control/group from the root group, following only
     * own `FormGroup` segments. Returns `undefined` when any segment is missing
     * or is not a `FormGroup`.
     */
    getExistingControl(root: FormGroup, path: string[]): AbstractControl | undefined {
        let current: AbstractControl | undefined = root;

        for (const segment of path) {
            if (!(current instanceof FormGroup)) {
                return undefined;
            }
            current = this.getLiteralControl(current, segment);
            if (current === undefined) {
                return undefined;
            }
        }

        return current;
    }

    /**
     * Own literal control lookup. `FormGroup.get(name)` splits string paths on
     * dots, so bracket segments such as `a['b.c']` must be looked up directly.
     */
    getLiteralControl(group: FormGroup, key: string): AbstractControl | undefined {
        return Object.hasOwn(group.controls, key) ? group.controls[key] ?? undefined : undefined;
    }

    /**
     * Walks/creates the nested `FormGroup`s required by a dotted control path.
     * Created groups are tracked so they can be removed again on cleanup.
     * Returns the resolved group, the existing control/group that blocks the
     * bind, or `null` when a group could not be created.
     */
    ensureFormGroupPath(root: FormGroup, segments: string[]): FGWireGroupPath | null {
        let current = root;

        for (const [index, segment] of segments.entries()) {
            const existing = this.getLiteralControl(current, segment);

            if (existing == null) {
                const group = new FormGroup({});
                try {
                    current.addControl(segment, group);
                } catch (error) {
                    logError('Error creating nested form group.', error);
                    this.pruneCreatedFormGroups();
                    return null;
                }
                this._createdFormGroups.push({ parent: current, key: segment, group });
                current = group;
            } else if (existing instanceof FormGroup) {
                if (this.policy()?.allowExistingControls !== true) {
                    logWarning(`Cannot reuse existing nested form group "${segment}" because formControlPolicy disables it.`);
                    this.pruneCreatedFormGroups();
                    return { blocker: existing, segmentIndex: index };
                }
                current = existing;
            } else {
                logWarning(`Cannot create nested form group "${segment}" because a different control already exists.`);
                this.pruneCreatedFormGroups();
                return { blocker: existing, segmentIndex: index };
            }
        }

        return { group: current };
    }

    /**
     * Removes created intermediate groups that are detached or still empty.
     * Used after a failed wiring attempt and during cleanup.
     */
    pruneCreatedFormGroups(): void {
        const kept: Array<{ parent: FormGroup; key: string; group: FormGroup }> = [];

        for (let index = this._createdFormGroups.length - 1; index >= 0; index--) {
            const entry = this._createdFormGroups[index];
            let remove = false;

            try {
                remove = this.getLiteralControl(entry.parent, entry.key) === entry.group
                    && Object.keys(entry.group.controls).length === 0;
                if (remove) {
                    entry.parent.removeControl(entry.key);
                }
            } catch {
                remove = false;
            }

            if (!remove) {
                kept.unshift(entry);
            }
        }

        this._createdFormGroups = kept;
    }

    /** Intermediate groups created while wiring a dotted control name. */
    private _createdFormGroups: Array<{ parent: FormGroup; key: string; group: FormGroup }> = [];

    /** Removes the created groups that are empty and forgets the others. */
    clear(): void {
        this.pruneCreatedFormGroups();
        this._createdFormGroups = [];
    }
}
