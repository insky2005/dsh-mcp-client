/** Protocol-connection state owned by Core; host registration states are separate. */
export type ConnectionState = {
    state: 'connecting';
} | {
    state: 'connected';
    tools: number;
} | {
    state: 'reconnecting';
    attempt: number;
    maxAttempts: number;
    nextRetryAt?: number;
    lastError: string;
} | {
    state: 'authorizing';
    authorizationUrl?: string;
    lastError?: string;
} | {
    state: 'failed';
    error: string;
};
