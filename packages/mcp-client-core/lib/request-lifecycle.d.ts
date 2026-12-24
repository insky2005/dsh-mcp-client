/** Cancellable, pausable wall-clock deadline for one top-level MCP request. */
export interface RequestLifecycleOptions {
    timeoutMs: number;
    timedOutMessage: string;
    cancelledMessage: string;
    finishedMessage: string;
}
export declare class RequestLifecycle {
    private readonly options;
    readonly requestAbort: AbortController;
    readonly settled: AbortController;
    private timer;
    private startedAt;
    private remaining;
    private pauseCount;
    private _timedOut;
    private _cancelledByUser;
    constructor(options: RequestLifecycleOptions);
    get timedOut(): boolean;
    get cancelledByUser(): boolean;
    private clearTimer;
    private startTimer;
    extendTimeout(ms: number): void;
    cancel(): void;
    pauseTimeout(): () => void;
    dispose(): void;
}
