/** Bounded exponential reconnect delay for attempt 1, 2, ... (milliseconds). */
import type { ReconnectConfig } from './config.js';
export declare function reconnectDelayMs(attempt: number, policy: ReconnectConfig): number;
