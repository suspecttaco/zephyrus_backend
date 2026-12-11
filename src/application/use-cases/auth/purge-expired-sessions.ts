import type { IRefreshSessionRepository } from "../../../domain/repositories/refresh-session-repository.js";

export const PURGE_BATCH_SIZE = 500;
export const PURGE_MAX_BATCHES = 100;

export class PurgeExpiredRefreshSessions {
    constructor(
        private readonly sessions: Pick<IRefreshSessionRepository, "deleteExpired">,
        private readonly now: () => Date,
    ) {}

    async execute(options: { batch?: number; maxBatches?: number } = {}): Promise<{ deleted: number }> {
        const batch = options.batch ?? PURGE_BATCH_SIZE;
        const maxBatches = options.maxBatches ?? PURGE_MAX_BATCHES;
        const before = this.now();
        let deleted = 0;
        for (let round = 0; round < maxBatches; round += 1) {
            const removed = await this.sessions.deleteExpired(before, batch);
            deleted += removed;
            if (removed < batch) break;
        }
        return { deleted };
    }
}
