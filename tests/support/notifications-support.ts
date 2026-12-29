import { SettlementEventPublisher } from "../../src/application/settlement-events.js";
import { registerJobHandlers } from "../../src/application/register-job-handlers.js";
import { noCharge } from "./no-charge.js";
import { QueueNotificationObserver } from "../../src/application/settlement-observers/queue-notification-observer.js";
import type { JobQueue } from "../../src/application/job-queue.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../../src/infrastructure/queue/memory-job-queue.js";
import type { AppOverrides } from "./rbac-support.js";
import { startEntitiesApp } from "./entities-support.js";
import type { EntitiesApp } from "./entities-support.js";
import { fixedTimeZoneResolver } from "../../src/application/time-zone-resolver.js";

export interface NotificationsApp extends EntitiesApp {
    queue: InMemoryJobQueue;
    worker: InMemoryJobWorker;
    settle: () => Promise<void>;
}

const POLICY = { maxAttempts: 3, baseMs: 10, maxMs: 100 };

export async function startNotificationsApp(
    options: {
        queue?: (inner: InMemoryJobQueue) => JobQueue;
        overrides?: AppOverrides;
        log?: (name: string, error: unknown) => void;
        enqueueTimeoutMs?: number;
    } = {},
): Promise<NotificationsApp> {
    const queue = new InMemoryJobQueue({ policy: POLICY, maxPayloadBytes: 65_536 });
    const worker = new InMemoryJobWorker(queue, { concurrency: 2, shutdownTimeoutMs: 1000 });
    const publisher = new SettlementEventPublisher(() => undefined);
    publisher.subscribe(
        new QueueNotificationObserver(
            options.queue?.(queue) ?? queue,
            options.enqueueTimeoutMs ?? 500,
            options.log ?? (() => undefined),
        ),
    );
    const extra = options.overrides;
    const app = await startEntitiesApp((repos) => ({
        settlementEvents: publisher,
        ...(typeof extra === "function" ? extra(repos) : extra),
    }));
    registerJobHandlers(worker, {
        zones: fixedTimeZoneResolver(),
        history: app.repos.settlementHistoryRepository,
        settlements: app.repos.settlementRepository,
        notifications: app.repos.notificationRepository,
        users: app.repos.userRepository,
        accounts: app.repos.accountRepository,
        preferences: app.repos.userPreferencesRepository,
        purchases: app.repos.installmentPurchaseRepository,
        charge: noCharge,
    });
    await worker.start();
    const close = app.close;
    return {
        ...app,
        queue,
        worker,
        settle: async () => {
            await new Promise<void>((resolve) => setImmediate(resolve));
            await worker.drain();
        },
        close: async () => {
            await close();
            await worker.stop();
            await queue.close();
        },
    };
}

export async function withNotifications(
    run: (app: NotificationsApp) => Promise<void>,
    options: Parameters<typeof startNotificationsApp>[0] = {},
): Promise<void> {
    const app = await startNotificationsApp(options);
    try {
        await run(app);
    } finally {
        await app.close();
    }
}
