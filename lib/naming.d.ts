/**
 * Build the DSH tool name for an upstream MCP tool.
 *
 * A legal name of at most 64 characters is used as-is. Anything that needs
 * normalization, or is too long, is truncated to 51 characters and suffixed
 * with a 12-hex-character digest of `(serverName, rawName)`.
 */
export declare function publicToolName(serverName: string, rawName: string): string;
