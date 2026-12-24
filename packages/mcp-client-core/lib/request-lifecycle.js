export class RequestLifecycle {
    options;
    requestAbort = new AbortController();
    settled = new AbortController();
    timer;
    startedAt = Date.now();
    remaining;
    pauseCount = 0;
    _timedOut = false;
    _cancelledByUser = false;
    constructor(options) {
        this.options = options;
        this.remaining = options.timeoutMs;
        this.startTimer(this.remaining);
    }
    get timedOut() { return this._timedOut; }
    get cancelledByUser() { return this._cancelledByUser; }
    clearTimer() {
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }
    startTimer(ms) {
        this.clearTimer();
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this._timedOut = true;
            this.requestAbort.abort(new Error(this.options.timedOutMessage));
        }, ms);
    }
    extendTimeout(ms) {
        if (this.pauseCount === 0) {
            this.remaining = Math.max(0, this.remaining - (Date.now() - this.startedAt));
            this.startedAt = Date.now();
        }
        this.remaining = Math.max(this.remaining, ms);
        if (this.pauseCount === 0)
            this.startTimer(this.remaining);
    }
    cancel() {
        if (this.requestAbort.signal.aborted)
            return;
        this._cancelledByUser = true;
        this.requestAbort.abort(new Error(this.options.cancelledMessage));
    }
    pauseTimeout() {
        if (this.pauseCount === 0) {
            this.clearTimer();
            this.remaining -= Date.now() - this.startedAt;
        }
        this.pauseCount += 1;
        let resumed = false;
        return () => {
            if (resumed)
                return;
            resumed = true;
            this.pauseCount -= 1;
            if (this.pauseCount === 0) {
                if (this.remaining <= 0) {
                    this._timedOut = true;
                    this.requestAbort.abort(new Error(this.options.timedOutMessage));
                }
                else {
                    this.startedAt = Date.now();
                    this.startTimer(this.remaining);
                }
            }
        };
    }
    dispose() {
        this.clearTimer();
        this.settled.abort(new Error(this.options.finishedMessage));
        this.requestAbort.abort(new Error(this.options.finishedMessage));
    }
}
