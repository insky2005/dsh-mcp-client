/** Turn arbitrary thrown values into a readable one-line diagnostic. */
/**
 * Flatten an error chain (Node fetch failures hide `ECONNREFUSED` in
 * `cause`) and include a machine code when it adds information. Never emit
 * stack traces or configuration values.
 */
export declare function describeError(error: unknown, seen?: Set<unknown>): string;
