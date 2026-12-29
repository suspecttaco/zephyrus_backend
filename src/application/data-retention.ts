import { STORED_RETENTION_CATEGORIES } from "../domain/repositories/data-retention-repository.js";
import type {
    IDataRetentionRepository,
    StoredRetentionCategory,
    TableSize,
} from "../domain/repositories/data-retention-repository.js";
import { countOldDeadLetters } from "./dead-letter-purge.js";
import type { JobQueue } from "./job-queue.js";
import { log } from "./logging/logger.js";
import type { Logger } from "./logging/logger.js";

export type RetentionCategory = StoredRetentionCategory | "dead_letters";

export const RETENTION_DAYS: Readonly<Record<RetentionCategory, number>> = {
    sessions: 0,
    account_tokens: 0,
    expense_requests: 30,
    household_invitations: 0,
    dead_letters: 30,
};

export const RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const RETENTION_BATCH_SIZE = 500;
export const RETENTION_MAX_BATCHES = 20;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionRun {
    now: Date;
    dryRun?: boolean;
    shouldStop?: () => boolean;
}

export interface RetentionReport {
    dryRun: boolean;
    categories: Partial<Record<RetentionCategory, number>>;
    failed: RetentionCategory[];
    databaseBytes: number | null;
    tables: TableSize[] | null;
}

interface Category {
    name: RetentionCategory;
    count: (before: Date) => Promise<number>;
    delete: (before: Date, limit: number) => Promise<number>;
}

export class RunDataRetention {
    constructor(
        private readonly repository: IDataRetentionRepository,
        private readonly queue?: Pick<JobQueue, "deadLetters" | "discardDeadLetter" | "purgeDeadLetters">,
        private readonly logger: Logger = log,
    ) {}

    async execute({ now, dryRun = false, shouldStop = () => false }: RetentionRun): Promise<RetentionReport> {
        const report: RetentionReport = { dryRun, categories: {}, failed: [], databaseBytes: null, tables: null };
        for (const category of this.categories()) {
            if (shouldStop()) break;
            const before = new Date(now.getTime() - RETENTION_DAYS[category.name] * DAY_MS);
            try {
                if (dryRun) report.categories[category.name] = await category.count(before);
                else await this.sweep(category, before, report, shouldStop);
            } catch (error) {
                this.fail(report, category.name, error);
            }
        }
        await this.measure(report);
        if (!dryRun) {
            this.logger.info("data_retention_swept", {
                deleted: report.categories,
                failed: report.failed,
                databaseBytes: report.databaseBytes,
            });
        }
        return report;
    }

    // Se anota lote a lote: un fallo a media categoría no esconde lo que ya se borró.
    private async sweep(
        category: Category,
        before: Date,
        report: RetentionReport,
        shouldStop: () => boolean,
    ): Promise<void> {
        let total = 0;
        report.categories[category.name] = 0;
        for (let batch = 0; batch < RETENTION_MAX_BATCHES && !shouldStop(); batch += 1) {
            const deleted = await category.delete(before, RETENTION_BATCH_SIZE);
            total += deleted;
            report.categories[category.name] = total;
            if (deleted < RETENTION_BATCH_SIZE) break;
        }
    }

    private categories(): Category[] {
        const stored = STORED_RETENTION_CATEGORIES.map((name): Category => {
            return {
                name,
                count: (before) => this.repository.count(name, before),
                delete: (before, limit) => this.repository.delete(name, before, limit),
            };
        });
        const { queue } = this;
        if (!queue) return stored;
        return [
            ...stored,
            {
                name: "dead_letters",
                count: (before) => countOldDeadLetters(queue, before),
                delete: (before, limit) => queue.purgeDeadLetters(before, limit),
            },
        ];
    }

    private async measure(report: RetentionReport): Promise<void> {
        try {
            const size = await this.repository.size();
            report.databaseBytes = size?.databaseBytes ?? null;
            report.tables = size?.tables ?? null;
        } catch (error) {
            this.logger.error("data_retention_failed", { category: "size", error: errorName(error) });
        }
    }

    private fail(report: RetentionReport, category: RetentionCategory, error: unknown): void {
        report.failed.push(category);
        this.logger.error("data_retention_failed", { category, error: errorName(error) });
    }
}

function errorName(error: unknown): string {
    return error instanceof Error ? error.constructor.name : "unknown";
}
