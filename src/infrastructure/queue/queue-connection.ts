import type { ConnectionOptions } from "bullmq";
import { lineLogger } from "../../application/logging/logger.js";
import type { Logger } from "../../application/logging/logger.js";
import type { RedisConfig } from "../connections/redis-config.js";
import { reconnectDelay } from "../connections/redis-connection.js";

export type QueueRole = "producer" | "worker";

export type EnabledRedisConfig = Extract<RedisConfig, { enabled: true }>;

export function buildBullConnection(config: EnabledRedisConfig, role: QueueRole): ConnectionOptions {
    const common = {
        url: config.url,
        connectTimeout: config.connectTimeoutMs,
        retryStrategy: reconnectDelay,
    };
    // BullMQ exige maxRetriesPerRequest null y cola offline en el worker (comandos bloqueantes que esperan
    // a la reconexion); el productor falla rapido para que enqueue no espere a un Redis caido.
    if (role === "worker") return { ...common, maxRetriesPerRequest: null, enableOfflineQueue: true };
    return { ...common, maxRetriesPerRequest: 1, enableOfflineQueue: false };
}

function errorCode(error: unknown): string | undefined {
    const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
    return typeof code === "string" ? code : undefined;
}

export class ConnectionWatcher {
    private reported: "up" | "down" | undefined;

    private readonly logger: Logger;

    constructor(sink?: (line: string) => void) {
        this.logger = lineLogger(sink);
    }

    get state(): "up" | "down" | "unknown" {
        return this.reported ?? "unknown";
    }

    down(error?: unknown): void {
        if (this.reported === "down") return;
        this.reported = "down";
        this.logger.warn("queue_runtime_warning", { state: "unavailable", code: errorCode(error) });
    }

    up(): void {
        if (this.reported === "down") this.logger.info("queue_runtime_warning", { state: "recovered" });
        this.reported = "up";
    }
}

interface Observable {
    on(event: "error", listener: (error: unknown) => void): unknown;
    getBackend(): { on(event: "ready" | "close", listener: () => void): unknown };
}

export function watchConnection(source: Observable, watcher: ConnectionWatcher): () => void {
    let muted = false;
    // Sin listener de "error" un fallo de conexion no manejado tumbaria el proceso.
    source.on("error", (error) => {
        if (!muted) watcher.down(error);
    });
    const backend = source.getBackend();
    backend.on("ready", () => {
        if (!muted) watcher.up();
    });
    backend.on("close", () => {
        if (!muted) watcher.down();
    });
    // Cerrar la conexion a proposito no debe avisarse como caida.
    return () => {
        muted = true;
    };
}
