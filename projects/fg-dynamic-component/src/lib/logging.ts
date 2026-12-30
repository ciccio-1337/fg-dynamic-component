import { isDevMode } from '@angular/core';

export function logWarning(message: string): void {
    if (isDevMode()) {
        console.warn(`[fg-dynamic] ${message}`);
    }
}

export function logError(message: string, error?: unknown): void {
    if (!isDevMode()) {
        return;
    }
    const detail = error instanceof Error ? ` (${error.name})` : '';
    console.error(`[fg-dynamic] ${message}${detail}`);
}
