import type { ShutdownStep } from "./shutdown.js";

interface Closable {
    close(): Promise<void>;
}

interface Stoppable {
    stop(): Promise<void>;
}

// El orden importa: los sockets WebSocket se cierran antes que el servidor HTTP (server.close espera a las conexiones
// abiertas), la proyección deja de leer el log antes de cerrar la base, el barrido deja de encolar antes de
// parar el worker, el pool de cómputo cierra cuando ya no entran peticiones HTTP, y la cola y la base se cierran al
// final, cuando nada que las use sigue en vuelo.
export function serverShutdownSteps(parts: {
    closeHttp: () => Promise<void>;
    realtime?: Closable;
    projections?: Stoppable;
    background?: Stoppable;
    worker?: Stoppable;
    compute?: Closable;
    queue: Closable;
    redis?: Closable;
    persistence: Closable;
}): ShutdownStep[] {
    return [
        { name: "realtime", run: () => parts.realtime?.close() ?? Promise.resolve() },
        { name: "http server", run: parts.closeHttp },
        { name: "projections", run: () => parts.projections?.stop() ?? Promise.resolve() },
        { name: "notification reconciler", run: () => parts.background?.stop() ?? Promise.resolve() },
        { name: "worker", run: () => parts.worker?.stop() ?? Promise.resolve() },
        { name: "compute pool", run: () => parts.compute?.close() ?? Promise.resolve() },
        { name: "queue", run: () => parts.queue.close() },
        { name: "redis", run: () => parts.redis?.close() ?? Promise.resolve() },
        { name: "persistence", run: () => parts.persistence.close() },
    ];
}

export function workerShutdownSteps(parts: {
    background?: Stoppable;
    worker: Stoppable;
    queue: Closable;
    persistence?: Closable;
}): ShutdownStep[] {
    const steps: ShutdownStep[] = [];
    const { background, persistence } = parts;
    if (background) steps.push({ name: "notification reconciler", run: () => background.stop() });
    steps.push({ name: "worker", run: () => parts.worker.stop() }, { name: "queue", run: () => parts.queue.close() });
    if (persistence) steps.push({ name: "persistence", run: () => persistence.close() });
    return steps;
}
