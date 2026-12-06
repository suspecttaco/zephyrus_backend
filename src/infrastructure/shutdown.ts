import { log } from "../application/logging/logger.js";
import type { Logger } from "../application/logging/logger.js";

export interface ShutdownStep {
    name: string;
    run: () => Promise<void>;
}

export interface ShutdownOptions {
    label: string;
    steps: ShutdownStep[];
    forcedExitMs: number;
    logger?: Logger;
    exit: (code: number) => void;
    describe: (error: unknown) => string;
}

export interface Shutdown {
    (signal: string, code?: number): Promise<void>;
    inProgress(): boolean;
}

export function createShutdown(options: ShutdownOptions): Shutdown {
    const logger = options.logger ?? log;
    let running: Promise<void> | undefined;

    const run = async (signal: string, code: number): Promise<void> => {
        logger.info("server_stopping", { label: options.label, signal, pid: process.pid });
        setTimeout(() => {
            options.exit(1);
        }, options.forcedExitMs).unref();
        let exitCode = code;
        for (const step of options.steps) {
            try {
                await step.run();
            } catch (error) {
                logger.error("shutdown_step_failed", {
                    label: options.label,
                    step: step.name,
                    error: options.describe(error),
                });
                exitCode = 1;
            }
        }
        options.exit(exitCode);
    };

    // Un segundo aviso no reinicia el cierre: se devuelve la misma promesa.
    const shutdown = (signal: string, code = 0): Promise<void> => {
        running ??= run(signal, code);
        return running;
    };
    return Object.assign(shutdown, { inProgress: () => running !== undefined });
}
