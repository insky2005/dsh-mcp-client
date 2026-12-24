/** Cancellable, pausable wall-clock deadline for one top-level MCP request. */
export interface RequestLifecycleOptions {
  timeoutMs: number
  timedOutMessage: string
  cancelledMessage: string
  finishedMessage: string
}

export class RequestLifecycle {
  readonly requestAbort = new AbortController()
  readonly settled = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined
  private startedAt = Date.now()
  private remaining: number
  private pauseCount = 0
  private _timedOut = false
  private _cancelledByUser = false

  constructor(private readonly options: RequestLifecycleOptions) {
    this.remaining = options.timeoutMs
    this.startTimer(this.remaining)
  }

  get timedOut(): boolean { return this._timedOut }
  get cancelledByUser(): boolean { return this._cancelledByUser }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private startTimer(ms: number): void {
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = undefined
      this._timedOut = true
      this.requestAbort.abort(new Error(this.options.timedOutMessage))
    }, ms)
  }

  extendTimeout(ms: number): void {
    if (this.pauseCount === 0) {
      this.remaining = Math.max(0, this.remaining - (Date.now() - this.startedAt))
      this.startedAt = Date.now()
    }
    this.remaining = Math.max(this.remaining, ms)
    if (this.pauseCount === 0) this.startTimer(this.remaining)
  }

  cancel(): void {
    if (this.requestAbort.signal.aborted) return
    this._cancelledByUser = true
    this.requestAbort.abort(new Error(this.options.cancelledMessage))
  }

  pauseTimeout(): () => void {
    if (this.pauseCount === 0) {
      this.clearTimer()
      this.remaining -= Date.now() - this.startedAt
    }
    this.pauseCount += 1
    let resumed = false
    return () => {
      if (resumed) return
      resumed = true
      this.pauseCount -= 1
      if (this.pauseCount === 0) {
        if (this.remaining <= 0) {
          this._timedOut = true
          this.requestAbort.abort(new Error(this.options.timedOutMessage))
        } else {
          this.startedAt = Date.now()
          this.startTimer(this.remaining)
        }
      }
    }
  }

  dispose(): void {
    this.clearTimer()
    this.settled.abort(new Error(this.options.finishedMessage))
    this.requestAbort.abort(new Error(this.options.finishedMessage))
  }
}
