import { randomUUID } from "node:crypto";
import {
    QueueUnavailableError,
    type EnqueueOptions,
    type EnqueueReceipt,
    type JobData,
} from "../../src/application/job-queue.js";
import { Account } from "../../src/domain/entities/account.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/memory-job-queue.js";
import { DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";

export const POLICY = { maxAttempts: 3, baseMs: 10, maxMs: 100 };

export interface RecordedJob {
    name: string;
    data: JobData;
    options: EnqueueOptions | undefined;
}

export class RecordingQueue extends InMemoryJobQueue {
    readonly recorded: RecordedJob[] = [];
    down = false;

    constructor() {
        super({ policy: POLICY, maxPayloadBytes: 65_536 });
    }

    override enqueue(name: string, data: JobData, options?: EnqueueOptions): Promise<EnqueueReceipt> {
        if (this.down) return Promise.reject(new QueueUnavailableError());
        this.recorded.push({ name, data, options });
        return super.enqueue(name, data, options);
    }
}

export async function cutoffWorld() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const card = async (
        cutOffDay: number | null,
        options: { userId?: string; spent?: number; type?: AccountType; name?: string; paymentDueDays?: number } = {},
    ): Promise<Account> => {
        const type = options.type ?? AccountType.CREDIT;
        const account = Account.create({
            id: randomUUID(),
            userId: options.userId ?? DEMO_USER_ID,
            name: options.name ?? "Visa",
            type,
            creditLimitInCents: type === AccountType.CREDIT ? 10_000_000 : undefined,
            cutOffDay,
            paymentDueDays: options.paymentDueDays,
        });
        if (options.spent !== undefined && options.spent > 0) {
            account.applyMovement(MovementType.EXPENSE, Money.fromCents(options.spent));
        }
        await repos.accountRepository.save(account);
        return account;
    };
    return { repos, card, DEMO_USER_ID, OTHER_USER_ID };
}

export const at = (iso: string): Date => new Date(`${iso}T18:00:00Z`);
