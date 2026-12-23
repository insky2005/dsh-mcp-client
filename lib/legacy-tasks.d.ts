/**
 * Wire schemas for the 2025-11-25 (legacy) Tasks specification. The SDK 2.6
 * keeps the types only as deprecated compatibility vocabulary without a
 * runtime, so these minimal schemas supply the result validation used by the
 * custom-request overload of Client.request().
 */
import { z } from 'zod';
export declare const LegacyTaskStatusSchema: z.ZodEnum<{
    working: "working";
    input_required: "input_required";
    completed: "completed";
    failed: "failed";
    cancelled: "cancelled";
}>;
/** The Task shape returned by CreateTaskResult, tasks/get, and tasks/cancel. */
export declare const LegacyTaskSchema: z.ZodObject<{
    taskId: z.ZodString;
    status: z.ZodEnum<{
        working: "working";
        input_required: "input_required";
        completed: "completed";
        failed: "failed";
        cancelled: "cancelled";
    }>;
    ttl: z.ZodUnion<readonly [z.ZodNumber, z.ZodNull]>;
    createdAt: z.ZodString;
    lastUpdatedAt: z.ZodString;
    pollInterval: z.ZodOptional<z.ZodNumber>;
    statusMessage: z.ZodOptional<z.ZodString>;
}, z.core.$loose>;
export type LegacyTask = z.infer<typeof LegacyTaskSchema>;
/** A task-augmented tools/call may return the task handle or an ordinary result. */
export declare const LegacyCallToolResponseSchema: z.ZodUnion<readonly [z.ZodObject<{
    task: z.ZodObject<{
        taskId: z.ZodString;
        status: z.ZodEnum<{
            working: "working";
            input_required: "input_required";
            completed: "completed";
            failed: "failed";
            cancelled: "cancelled";
        }>;
        ttl: z.ZodUnion<readonly [z.ZodNumber, z.ZodNull]>;
        createdAt: z.ZodString;
        lastUpdatedAt: z.ZodString;
        pollInterval: z.ZodOptional<z.ZodNumber>;
        statusMessage: z.ZodOptional<z.ZodString>;
    }, z.core.$loose>;
}, z.core.$loose>, z.ZodRecord<z.ZodString, z.ZodUnknown>]>;
/** tasks/result has the shape of the original request's result (CallToolResult for tools/call). */
export declare const LegacyTaskResultSchema: z.ZodRecord<z.ZodString, z.ZodUnknown>;
/** 2025-11-25 tasks/list result: a page of Task objects plus an optional cursor. */
export declare const LegacyTaskListResultSchema: z.ZodObject<{
    tasks: z.ZodArray<z.ZodObject<{
        taskId: z.ZodString;
        status: z.ZodEnum<{
            working: "working";
            input_required: "input_required";
            completed: "completed";
            failed: "failed";
            cancelled: "cancelled";
        }>;
        ttl: z.ZodUnion<readonly [z.ZodNumber, z.ZodNull]>;
        createdAt: z.ZodString;
        lastUpdatedAt: z.ZodString;
        pollInterval: z.ZodOptional<z.ZodNumber>;
        statusMessage: z.ZodOptional<z.ZodString>;
    }, z.core.$loose>>;
    nextCursor: z.ZodOptional<z.ZodString>;
}, z.core.$loose>;
export type LegacyTaskListResult = z.infer<typeof LegacyTaskListResultSchema>;
