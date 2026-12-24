/** Remembers resolved secrets and removes them from diagnostics. */
export declare class SecretRedactor {
    private readonly secrets;
    remember(value: string | undefined): string | undefined;
    redact(text: string): string;
}
