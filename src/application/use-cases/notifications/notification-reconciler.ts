import { lineLogger } from "../../logging/logger.js";
import type { Logger } from "../../logging/logger.js";
import type { ReconcileReport } from "./reconcile-notifications.js";

export interface NotificationReconcilerOptions {
    run: (control: { stopping: () => boolean }) => Promise<ReconcileReport>;
    intervalMs: number;
    setTimer?: (callback: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    log?: (message: string) => void;
    label?: string;
}

// Temporizador encadenado y no setInterval: el siguiente ciclo se programa al terminar el actual, así que nunca se
// solapan aunque el barrido tarde más que el intervalo.
export class NotificationReconciler {
    private readonly setTimer: (callback: () => void, ms: number) => unknown;
    private readonly clearTimer: (handle: unknown) => void;
    private readonly logger: Logger;
    private readonly label: string;
    private timer: unknown;
    private current: Promise<void> | undefined;
    private started = false;
    private stopped = false;

    constructor(private readonly options: NotificationReconcilerOptions) {
        this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
        this.clearTimer =
            options.clearTimer ??
            ((handle) => {
                clearTimeout(handle as NodeJS.Timeout);
            });
        this.label = options.label ?? "reconcile";
        this.logger = lineLogger(options.log);
    }

    start(): void {
        if (this.started) return;
        this.started = true;
        this.tick();
    }

    async stop(): Promise<void> {
        this.stopped = true;
        if (this.timer !== undefined) this.clearTimer(this.timer);
        this.timer = undefined;
        await this.current;
    }

    private tick(): void {
        this.timer = undefined;
        if (this.stopped) return;
        this.current = this.cycle();
    }

    private async cycle(): Promise<void> {
        try {
            const report = await this.options.run({ stopping: () => this.stopped });
            if (report.found > 0) {
                this.logger.info("reconcile_swept", {
                    sweep: this.label,
                    found: report.found,
                    enqueued: report.enqueued,
                    duplicates: report.duplicates,
                    failed: report.failed,
                });
            }
        } catch (error) {
            this.logger.error("reconcile_sweep_failed", {
                sweep: this.label,
                error: error instanceof Error ? error.constructor.name : "unknown",
            });
        }
        if (this.stopped) return;
        this.timer = this.setTimer(() => {
            this.tick();
        }, this.options.intervalMs);
    }
}
