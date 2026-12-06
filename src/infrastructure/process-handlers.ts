import { log } from "../application/logging/logger.js";
import type { LogEvent, Logger } from "../application/logging/logger.js";
import { redactText } from "../application/logging/redact.js";
import type { Shutdown } from "./shutdown.js";

const MESSAGE_MAX = 200;

type FailureEvent = "uncaughtException" | "unhandledRejection";

export interface ProcessTarget {
    on(event: FailureEvent, listener: (thrown: unknown) => void): unknown;
    off(event: FailureEvent, listener: (thrown: unknown) => void): unknown;
}

export interface ProcessHandlerOptions {
    target?: ProcessTarget;
    logger?: Logger;
    shutdown: Pick<Shutdown, "inProgress"> & ((signal: string, code?: number) => Promise<void>);
    exit: (code: number) => void;
}

function describeThrown(value: unknown): { errorName: string; message?: string } {
    try {
        if (value instanceof Error)
            return { errorName: value.constructor.name, message: redactText(value.message, MESSAGE_MAX) };
    } catch {
        return { errorName: "NonError" };
    }
    return { errorName: "NonError" };
}

// El estado tras una excepcion no capturada es indeterminado: se cierra con codigo 1 para que Docker reinicie el proceso.
export function installProcessHandlers(options: ProcessHandlerOptions): () => void {
    const target = options.target ?? process;
    const logger = options.logger ?? log;
    let failed = false;

    const onFailure =
        ({ event }: { event: LogEvent }) =>
        (thrown: unknown): void => {
            const alreadyClosing = failed || options.shutdown.inProgress();
            failed = true;
            try {
                logger.error(event, describeThrown(thrown));
            } catch {
                // Un logger roto no debe impedir la salida.
            }
            if (alreadyClosing) {
                options.exit(1);
                return;
            }
            try {
                options.shutdown(event, 1).catch(() => {
                    options.exit(1);
                });
            } catch {
                options.exit(1);
            }
        };

    const uncaught = onFailure({ event: "process_uncaught_exception" });
    const unhandled = onFailure({ event: "process_unhandled_rejection" });
    target.on("uncaughtException", uncaught);
    target.on("unhandledRejection", unhandled);
    return () => {
        target.off("uncaughtException", uncaught);
        target.off("unhandledRejection", unhandled);
    };
}
