import { fileURLToPath } from "node:url";
import workerpool from "workerpool";
import type {
    ComputeDriver,
    ComputeInput,
    ComputeOutput,
    ComputePool,
    ComputePoolStats,
    ComputeRunOptions,
    ComputeTaskName,
} from "../../application/compute-pool.js";
import { isComputeTaskName } from "../../application/compute/index.js";
import { ComputeTaskError, ComputeTimeoutError, ComputeUnavailableError } from "../../domain/errors.js";
import type { ComputeConfig } from "./compute-config.js";
import { resolveWorkerFile } from "./worker-file.js";

const FORCED_TERMINATE_WAIT_MS = 1000;
// Las tareas no registran limpieza propia: esperar más solo retrasa el reemplazo de un hilo ocupado en bucle síncrono.
const WORKER_CLEANUP_MS = 50;
const TERMINATED_MESSAGES = new Set(["Pool terminated", "Worker terminated"]);

export class WorkerPoolComputePool implements ComputePool {
    readonly driver: ComputeDriver = "workerpool";
    private readonly pool: workerpool.Pool;
    private inflight = 0;
    private closed = false;
    private closing: Promise<void> | undefined;

    constructor(
        private readonly config: ComputeConfig,
        workerFile: URL = resolveWorkerFile(),
    ) {
        // El límite de la cola lo lleva este adaptador: el de workerpool lanza un Error genérico y no distingue cierre.
        this.pool = workerpool.pool(fileURLToPath(workerFile), {
            workerType: "thread",
            minWorkers: config.minWorkers,
            maxWorkers: config.maxWorkers,
            workerTerminateTimeout: WORKER_CLEANUP_MS,
            workerThreadOpts: { env: {} },
        });
    }

    async run<N extends ComputeTaskName>(
        task: N,
        payload: ComputeInput<N>,
        options: ComputeRunOptions = {},
    ): Promise<ComputeOutput<N>> {
        if (this.closed) throw new ComputeUnavailableError("closed");
        if (!isComputeTaskName(task)) throw new ComputeUnavailableError("unknown-task");
        if (this.inflight >= this.config.maxWorkers + this.config.queueMax) {
            throw new ComputeUnavailableError("saturated");
        }
        const requested = options.timeoutMs;
        const timeoutMs =
            requested !== undefined && Number.isFinite(requested) && requested > 0
                ? Math.min(requested, this.config.taskTimeoutMs)
                : this.config.taskTimeoutMs;
        this.inflight += 1;
        try {
            return (await this.pool.exec(task, [payload]).timeout(timeoutMs)) as ComputeOutput<N>;
        } catch (error) {
            throw this.translate(error);
        } finally {
            this.inflight -= 1;
        }
    }

    stats(): ComputePoolStats {
        const { totalWorkers, busyWorkers, idleWorkers, pendingTasks, activeTasks } = this.pool.stats();
        return { driver: "workerpool", totalWorkers, busyWorkers, idleWorkers, pendingTasks, activeTasks };
    }

    close(): Promise<void> {
        this.closed = true;
        this.closing ??= this.shutdown();
        return this.closing;
    }

    private translate(error: unknown): Error {
        if (error instanceof workerpool.Promise.TimeoutError) return new ComputeTimeoutError({ cause: error });
        if (error instanceof workerpool.TerminateError) {
            return new ComputeUnavailableError(this.closed ? "closed" : "crashed", { cause: error });
        }
        if (this.closed && error instanceof Error && TERMINATED_MESSAGES.has(error.message)) {
            return new ComputeUnavailableError("closed", { cause: error });
        }
        return new ComputeTaskError({ cause: error });
    }

    private async shutdown(): Promise<void> {
        const graceMs = this.config.shutdownTimeoutMs;
        let timer: NodeJS.Timeout | undefined;
        const expired = new Promise<boolean>((resolve) => {
            timer = setTimeout(() => {
                resolve(false);
            }, graceMs);
        });
        const graceful = this.pool.terminate(false, graceMs).then(
            () => true,
            () => false,
        );
        const finished = await Promise.race([graceful, expired]);
        clearTimeout(timer);
        if (!finished) {
            await this.pool.terminate(true, FORCED_TERMINATE_WAIT_MS).catch(() => undefined);
        }
    }
}
