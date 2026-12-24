export function reconnectDelayMs(attempt, policy) {
    return Math.min(policy.maxDelayMs, policy.initialDelayMs * 2 ** (attempt - 1));
}
