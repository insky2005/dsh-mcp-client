export type ConfigTransferFormat = 'json' | 'yaml';
export type ConfigTransferFormatInput = ConfigTransferFormat | 'auto';
export type ConfigImportMode = 'replace' | 'merge';
export interface ConfigImportResult {
    /** Validated, defaulted server entries ready to become `config.servers`. */
    servers: Record<string, unknown>;
    format: ConfigTransferFormat;
    /** Non-fatal things skipped while reading a foreign (standard) mcp.json. */
    warnings: string[];
}
export interface ConfigExportResult {
    text: string;
    filename: string;
}
/** A configuration document that cannot be read as an MCP server list. */
export declare class ConfigTransferError extends Error {
    constructor(message: string);
}
/** Parse a JSON/YAML config document and normalize it to this plugin's `config.servers` shape. */
export declare function parseConfigTransfer(text: string, format?: ConfigTransferFormatInput): ConfigImportResult;
/** Export the server list as a portable mcp.json document or its YAML rendering. */
export declare function exportConfigTransfer(servers: Record<string, unknown>, format: ConfigTransferFormat): ConfigExportResult;
/** Validate an imported (possibly merged) server map against the plugin config schema. */
export declare function validateConfigServers(servers: Record<string, unknown>): Record<string, unknown>;
