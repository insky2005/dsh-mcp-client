/**
 * Ask the host OS to open an already validated https URL in its default
 * browser. Resolves once the opener process has spawned; a later browser
 * failure is outside this call's control.
 */
export declare function openExternalUrl(url: string): Promise<void>;
