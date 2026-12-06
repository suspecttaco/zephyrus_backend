import type { StoredDomainEvent } from "../../domain/entities/domain-event.js";
import type { IEventRepository } from "../../domain/repositories/event-repository.js";
import type { IHouseholdProjectionRepository } from "../../domain/repositories/household-projection-repository.js";
import type { DomainEventHandler } from "../domain-event-bus.js";
import { log as logger } from "../logging/logger.js";
import type { UnitOfWork } from "../unit-of-work.js";
import { ProjectionDecodeError, projectEvent } from "./household-summary-projector.js";

export const DEFAULT_BATCH_SIZE = 200;

export interface ProjectionRunResult {
    applied: number;
    checkpoint: number;
}

export interface ProjectionLogMeta {
    sequence?: number;
    type?: string;
}

export type ProjectionFailureReason = "undecodable_event" | "store_error";

export interface ProjectionRunnerOptions {
    events: IEventRepository;
    projection: IHouseholdProjectionRepository;
    unitOfWork: UnitOfWork;
    batchSize?: number;
    // Sin intervalo no hay temporizador: las pruebas despiertan el runner a mano.
    intervalMs?: number;
    log?: (reason: ProjectionFailureReason, meta: ProjectionLogMeta) => void;
    schedule?: (tick: () => void, ms: number) => { cancel(): void };
}

function defaultSchedule(tick: () => void, ms: number): { cancel(): void } {
    const timer = setInterval(tick, ms);
    timer.unref();
    return {
        cancel: () => {
            clearInterval(timer);
        },
    };
}

// El bus solo despierta: el estado se deriva siempre del log en orden de secuencia, así que una entrega perdida,
// duplicada o desordenada no puede contar dos veces ni saltarse un evento.
export class HouseholdProjectionRunner implements DomainEventHandler {
    private readonly events: IEventRepository;
    private readonly projection: IHouseholdProjectionRepository;
    private readonly unitOfWork: UnitOfWork;
    private readonly batchSize: number;
    private readonly intervalMs: number;
    private readonly reportFailure: (reason: ProjectionFailureReason, meta: ProjectionLogMeta) => void;
    private readonly schedule: (tick: () => void, ms: number) => { cancel(): void };

    private chain: Promise<unknown> = Promise.resolve();
    private queued = 0;
    private dirty = false;
    private loop: Promise<void> | null = null;
    private timer: { cancel(): void } | null = null;
    private stopped = false;

    constructor(options: ProjectionRunnerOptions) {
        this.events = options.events;
        this.projection = options.projection;
        this.unitOfWork = options.unitOfWork;
        this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
        this.intervalMs = options.intervalMs ?? 0;
        this.reportFailure =
            options.log ??
            ((reason, meta) => {
                logger.error("projection_failed", { reason, ...meta });
            });
        this.schedule = options.schedule ?? defaultSchedule;
    }

    handle(_stored: StoredDomainEvent): void {
        this.wake();
    }

    catchUp(): Promise<ProjectionRunResult> {
        return this.exclusive(async () => {
            let applied = 0;
            for (;;) {
                const batch = await this.runBatch((note) => this.applyBatch(note));
                applied += batch.size;
                if (batch.size === 0) return { applied, checkpoint: batch.checkpoint };
            }
        });
    }

    rebuild(): Promise<ProjectionRunResult> {
        return this.exclusive(() =>
            this.runBatch((note) => this.replayAll(note)).then(({ size, checkpoint }) => ({
                applied: size,
                checkpoint,
            })),
        );
    }

    async idle(): Promise<void> {
        for (;;) {
            const pending = this.loop ?? (this.queued > 0 ? this.chain : null);
            if (!pending) return;
            await pending.catch(() => undefined);
        }
    }

    start(): void {
        if (this.stopped || this.timer) return;
        this.wake();
        if (this.intervalMs > 0)
            this.timer = this.schedule(() => {
                this.wake();
            }, this.intervalMs);
    }

    async stop(): Promise<void> {
        this.stopped = true;
        this.timer?.cancel();
        this.timer = null;
        await this.idle();
    }

    private wake(): void {
        if (this.stopped) return;
        this.dirty = true;
        if (this.loop) return;
        this.loop = this.drain();
    }

    private async drain(): Promise<void> {
        try {
            while (this.dirty) {
                this.dirty = false;
                try {
                    await this.catchUp();
                } catch {
                    // Ya registrado por runBatch; el siguiente despertar o tick reintenta desde el checkpoint.
                }
            }
        } finally {
            this.loop = null;
        }
    }

    private exclusive<T>(operation: () => Promise<T>): Promise<T> {
        this.queued += 1;
        const result = this.chain.then(operation);
        this.chain = result.then(
            () => undefined,
            () => undefined,
        );
        return result.finally(() => {
            this.queued -= 1;
        });
    }

    private async runBatch<T>(work: (noteFirst: (sequence: number) => void) => Promise<T>): Promise<T> {
        let failedAt: number | undefined;
        try {
            return await this.unitOfWork.run(() =>
                work((sequence) => {
                    failedAt = sequence;
                }),
            );
        } catch (error) {
            if (error instanceof ProjectionDecodeError) {
                this.reportFailure("undecodable_event", {
                    sequence: error.sequence,
                    type: error.type,
                });
            } else {
                this.reportFailure("store_error", { sequence: failedAt });
            }
            throw error;
        }
    }

    private async applyBatch(noteFirst: (sequence: number) => void): Promise<{ size: number; checkpoint: number }> {
        const checkpoint = await this.projection.lockCheckpoint();
        const batch = await this.events.readAfter(checkpoint, this.batchSize);
        if (batch.length === 0) return { size: 0, checkpoint };
        noteFirst(batch[0].sequence);
        for (const stored of batch) await projectEvent(stored, this.projection);
        const last = batch[batch.length - 1].sequence;
        await this.projection.advanceCheckpoint(last);
        return { size: batch.length, checkpoint: last };
    }

    // Una sola transacción: un lector ve el estado previo o el nuevo completo, nunca uno a medias.
    private async replayAll(noteFirst: (sequence: number) => void): Promise<{ size: number; checkpoint: number }> {
        await this.projection.lockCheckpoint();
        await this.projection.reset();
        let applied = 0;
        let checkpoint = 0;
        for (;;) {
            const batch = await this.events.readAfter(checkpoint, this.batchSize);
            if (batch.length === 0) return { size: applied, checkpoint };
            noteFirst(batch[0].sequence);
            for (const stored of batch) await projectEvent(stored, this.projection);
            checkpoint = batch[batch.length - 1].sequence;
            await this.projection.advanceCheckpoint(checkpoint);
            applied += batch.length;
        }
    }
}
