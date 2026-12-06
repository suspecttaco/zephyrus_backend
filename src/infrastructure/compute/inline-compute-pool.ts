import type {
    ComputeDriver,
    ComputeInput,
    ComputeOutput,
    ComputePool,
    ComputePoolStats,
    ComputeTaskName,
} from "../../application/compute-pool.js";
import { createComputeTasks, isComputeTaskName, type ComputeTasks } from "../../application/compute/index.js";
import { createDocumentRenderers } from "./documents/index.js";
import { ComputeTaskError, ComputeUnavailableError } from "../../domain/errors.js";

// Ejecuta en el hilo principal: código síncrono no se puede interrumpir, así que no hay tiempo límite por tarea.
export class InlineComputePool implements ComputePool {
    readonly driver: ComputeDriver = "inline";
    private readonly tasks: ComputeTasks = createComputeTasks({ threadId: 0, documents: createDocumentRenderers() });
    private closed = false;

    async run<N extends ComputeTaskName>(task: N, payload: ComputeInput<N>): Promise<ComputeOutput<N>> {
        if (this.closed) throw new ComputeUnavailableError("closed");
        if (!isComputeTaskName(task)) throw new ComputeUnavailableError("unknown-task");
        try {
            const execute = this.tasks[task] as (
                input: ComputeInput<N>,
            ) => ComputeOutput<N> | Promise<ComputeOutput<N>>;
            return await execute(payload);
        } catch (error) {
            throw new ComputeTaskError({ cause: error });
        }
    }

    stats(): ComputePoolStats {
        return { driver: "inline", totalWorkers: 0, busyWorkers: 0, idleWorkers: 0, pendingTasks: 0, activeTasks: 0 };
    }

    close(): Promise<void> {
        this.closed = true;
        return Promise.resolve();
    }
}
