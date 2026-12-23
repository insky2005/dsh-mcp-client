/**
 * `${credential:NAME}` expansion for MCP transport configuration.
 *
 * References are validated when the configuration is loaded, then resolved
 * afresh for every connection attempt through DSH's `ctx.credentials` seam.
 * Values are kept only for the lifetime of that connection and are redacted
 * from diagnostics, so a secret can never reach a status or error message.
 */
import type { ServerConfig } from './config.js';
/** A referenced credential has not been configured. */
export declare class MissingCredentialError extends Error {
    readonly code = "MCP_CREDENTIAL_NOT_FOUND";
    constructor(message: string);
}
/** Minimal credentials service surface used by template resolution. */
export interface CredentialResolver {
    resolve(ref: string): Promise<{
        value: string;
    } | undefined>;
}
/** Extract well-formed credential references from a configured string. */
export declare function credentialRefsIn(value: string): string[];
/** Reject `${...}` occurrences that are not exactly `${credential:NAME}`. */
export declare function assertTemplateSyntax(value: string, where: string): void;
/** Every configurable string that may contain a credential template. */
export declare function templatedFields(config: ServerConfig): Array<[string, string]>;
/** Remembers resolved secrets and removes them from arbitrary diagnostic text. */
export declare class SecretRedactor {
    private readonly secrets;
    /** Retain one secret and its URL-encoded spelling for redaction. */
    remember(value: string | undefined): string | undefined;
    /** Replace every remembered secret, longest first, with `[redacted]`. */
    redact(text: string): string;
}
/**
 * Resolve every template in one server config without mutating the configured
 * object. No credential service is required until a template is present.
 */
export declare function resolveServerConfig(config: ServerConfig, serverName: string, credentials: CredentialResolver | undefined, redactor: SecretRedactor, signal: AbortSignal): Promise<ServerConfig>;
