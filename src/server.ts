import { createApp } from "./presentation/app.js";
import { FeedbackThrottle } from "./application/feedback-throttle.js";
import { RegisterThrottle } from "./application/register-throttle.js";
import { WriteQuota } from "./application/write-quota.js";
import { RunDataRetention } from "./application/data-retention.js";
import { loadRetentionConfig } from "./infrastructure/retention/retention-config.js";
import { createRetentionSweeper } from "./infrastructure/retention/sweeper.js";
import { loadUsageLimitsConfig } from "./infrastructure/security/usage-limits-config.js";
import { SUPPORT_SWEEP_INTERVAL_MS } from "./application/account-support-processor.js";
import type { AccountSupportProcessor } from "./application/account-support-processor.js";
import { NotificationReconciler } from "./application/use-cases/notifications/notification-reconciler.js";
import { deriveAccountCodeKey } from "./domain/account-code.js";
import { describeFailure } from "./infrastructure/describe-failure.js";
import { createBcryptPasswordHasher } from "./infrastructure/security/bcrypt-password-hasher.js";
import { createJwtTokenService } from "./infrastructure/security/jose-token-service.js";
import { loadJwtConfig } from "./infrastructure/security/jwt-config.js";
import { loadPasswordHashingConfig } from "./infrastructure/security/password-hashing-config.js";
import { loadAuditSubjectConfig } from "./infrastructure/security/audit-subject-config.js";
import { loadServerConfig } from "./infrastructure/server-config.js";
import { loadPersistenceConfig } from "./infrastructure/persistence-config.js";
import { createPersistence } from "./infrastructure/persistence.js";
import { loadRedisConfig } from "./infrastructure/connections/redis-config.js";
import { LoginThrottle } from "./application/login-throttle.js";
import { InvitationThrottle } from "./application/invitation-throttle.js";
import { configureLogging, log } from "./application/logging/logger.js";
import { loadLogConfig } from "./infrastructure/log-config.js";
import { loadTrustProxy } from "./infrastructure/security/trust-proxy-config.js";
import { loadHttpLimits } from "./infrastructure/security/http-limits-config.js";
import { loadLoginRateLimitConfig } from "./infrastructure/security/login-rate-limit-config.js";
import {
    loadCookieConfig,
    loadRefreshRateLimitConfig,
    loadSessionConfig,
} from "./infrastructure/security/session-config.js";
import { RefreshThrottle } from "./application/refresh-throttle.js";
import { MemoryLoginAttemptStore } from "./application/memory-login-attempt-store.js";
import { RedisLoginAttemptStore } from "./infrastructure/security/redis-login-attempt-store.js";
import { MemoryTokenRevocationStore } from "./application/memory-token-revocation-store.js";
import { RedisTokenRevocationStore } from "./infrastructure/security/redis-token-revocation-store.js";
import { FailOpenTokenRevocationStore } from "./infrastructure/security/fail-open-token-revocation-store.js";
import { FallbackLoginAttemptStore } from "./infrastructure/security/fallback-login-attempt-store.js";
import { createRedisConnection } from "./infrastructure/connections/redis-connection.js";
import { loadMetricsConfig } from "./infrastructure/security/metrics-config.js";
import { loadCacheConfig } from "./infrastructure/cache/cache-config.js";
import { createCacheLayer } from "./infrastructure/cache/index.js";
import { loadQueueConfig } from "./infrastructure/queue/queue-config.js";
import { createQueueRuntime } from "./infrastructure/queue/create-queue-runtime.js";
import { loadComputeConfig } from "./infrastructure/compute/compute-config.js";
import { createComputePool } from "./infrastructure/compute/create-compute-pool.js";
import { createShutdown } from "./infrastructure/shutdown.js";
import { installProcessHandlers } from "./infrastructure/process-handlers.js";
import { serverShutdownSteps } from "./infrastructure/shutdown-steps.js";
import { createChargeInstallment } from "./application/installment-charge-wiring.js";
import { registerJobHandlers } from "./application/register-job-handlers.js";
import { PreferencesTimeZoneResolver } from "./application/time-zone-resolver.js";
import { DomainEventBus } from "./application/domain-event-bus.js";
import { HouseholdProjectionRunner } from "./application/projections/household-projection-runner.js";
import { loadProjectionConfig } from "./infrastructure/projections/projection-config.js";
import { SettlementEventPublisher } from "./application/settlement-events.js";
import { QueueNotificationObserver } from "./application/settlement-observers/queue-notification-observer.js";
import { loadNotificationConfig } from "./infrastructure/notifications/notification-config.js";
import {
    composeBackground,
    createNotificationBackground,
} from "./infrastructure/notifications/notification-runtime.js";
import { loadRealtimeConfig } from "./infrastructure/realtime/realtime-config.js";
import { CategoryResolver } from "./application/category-resolver.js";
import { BudgetExceededDetector } from "./application/realtime/budget-exceeded-detector.js";
import { RealtimeEventForwarder } from "./application/realtime/realtime-event-forwarder.js";
import { RealtimeHub } from "./application/realtime/realtime-hub.js";
import { createTokenAuthenticator } from "./presentation/authenticate.js";
import { QueueAccountEmailDispatcher } from "./application/account-email.js";
import { createAccountEmailRuntime } from "./infrastructure/mail/account-email-runtime.js";
import { loadMailConfig } from "./infrastructure/mail/mail-config.js";
import { deriveGoogleFlowKey } from "./application/google-flow-state.js";
import { loadGoogleConfig } from "./infrastructure/google/google-config.js";
import { createGoogleIdentityProvider } from "./infrastructure/google/google-identity-provider.js";
import { createMailMonitor } from "./infrastructure/mail/mail-monitor.js";
import { attachRealtimeServer, rejectRealtimeUpgrades } from "./presentation/realtime/realtime-server.js";

const MIN_FORCED_EXIT_MS = 10_000;
const FORCED_EXIT_MARGIN_MS = 3000;

async function main(): Promise<void> {
    // Toda la configuración se valida antes de abrir la base: un valor inválido debe abortar sin efectos.
    configureLogging(loadLogConfig(process.env));
    const jwtConfig = loadJwtConfig(process.env);
    if (jwtConfig.usingDevelopmentSecret) {
        log.warn("server_warning", { reason: "jwt_dev_secret" });
    }
    if (jwtConfig.usingWeakSecret) {
        log.warn("server_warning", { reason: "jwt_weak_secret" });
    }
    const { subjectKey: auditSubjectKey } = loadAuditSubjectConfig(process.env);
    const hashingConfig = loadPasswordHashingConfig(process.env);
    const { port } = loadServerConfig(process.env);
    const config = loadPersistenceConfig(process.env);
    const redisConfig = loadRedisConfig(process.env);
    const queueConfig = loadQueueConfig(process.env, redisConfig);
    const computeConfig = loadComputeConfig(process.env);
    const notificationConfig = loadNotificationConfig(process.env);
    const cacheConfig = loadCacheConfig(process.env);
    const metricsConfig = loadMetricsConfig(process.env);
    const projectionConfig = loadProjectionConfig(process.env);
    const loginRateLimit = loadLoginRateLimitConfig(process.env);
    const sessionConfig = loadSessionConfig(process.env);
    const refreshRateLimit = loadRefreshRateLimitConfig(process.env);
    const cookieConfig = loadCookieConfig(process.env);
    const httpLimits = loadHttpLimits(process.env);
    const trustProxy = loadTrustProxy(process.env);
    const realtimeConfig = loadRealtimeConfig(process.env);
    const mailConfig = loadMailConfig(process.env);
    const googleConfig = loadGoogleConfig(process.env);
    const usageLimits = loadUsageLimitsConfig(process.env);
    const retentionConfig = loadRetentionConfig(process.env);
    const passwordHasher = createBcryptPasswordHasher(hashingConfig);
    const tokenService = createJwtTokenService(jwtConfig);
    const persistence = await createPersistence(config);
    const compute = createComputePool(computeConfig);
    const queueRuntime = createQueueRuntime({ config: queueConfig, redisConfig });
    // La cola del observador es la misma instancia que consulta health.queue.
    const settlementEvents = new SettlementEventPublisher();
    settlementEvents.subscribe(
        new QueueNotificationObserver(queueRuntime.queue, queueConfig.enqueueTimeoutMs, (name, error) => {
            log.warn("notification_enqueue_failed", { name, reason: describeFailure(error) });
        }),
    );
    const redis = redisConfig.enabled ? createRedisConnection(redisConfig) : undefined;
    // get() lanza la conexión en segundo plano: el arranque no espera a Redis.
    const redisClient = redis?.get();

    const cache = createCacheLayer({
        persistence: {
            expenseRepository: persistence.expenseRepository,
            settlementRepository: persistence.settlementRepository,
            expenseCategoryRepository: persistence.expenseCategoryRepository,
            expenseParticipationRepository: persistence.expenseParticipationRepository,
            budgetRepository: persistence.budgetRepository,
            crossBalanceRepository: persistence.crossBalanceRepository,
            groupMembershipRepository: persistence.groupMembershipRepository,
            loanRepository: persistence.loanRepository,
            householdDebtRepository: persistence.householdDebtRepository,
            unitOfWork: persistence.unitOfWork,
        },
        config: cacheConfig,
        redis: redisClient,
    });

    const memoryAttempts = new MemoryLoginAttemptStore();
    const attemptStore = redisClient
        ? new FallbackLoginAttemptStore({
              primary: new RedisLoginAttemptStore(redisClient),
              fallback: memoryAttempts,
              isPrimaryUp: () => redisClient.state() === "up",
          })
        : memoryAttempts;
    const tokenRevocations = redisClient
        ? new FailOpenTokenRevocationStore({
              primary: new RedisTokenRevocationStore(redisClient),
              local: new MemoryTokenRevocationStore(),
              isPrimaryUp: () => redisClient.state() === "up",
          })
        : new MemoryTokenRevocationStore();

    // Sin envío de correo no hay código que exigir.
    const changeCodeKey = mailConfig.driver === "none" ? undefined : deriveAccountCodeKey(jwtConfig.secret.bytes());
    const accountEmail = createAccountEmailRuntime({
        config: mailConfig,
        attempts: attemptStore,
        users: persistence.userRepository,
        accountTokens: persistence.accountTokenRepository,
        codeKey: changeCodeKey,
    });

    const eventBus = new DomainEventBus();
    // Misma unidad de trabajo que la app: el lote de la proyección y el checkpoint se confirman juntos.
    const projectionRunner = new HouseholdProjectionRunner({
        events: persistence.eventRepository,
        projection: persistence.householdProjectionRepository,
        unitOfWork: cache.unitOfWork,
        batchSize: projectionConfig.batchSize,
        intervalMs: projectionConfig.catchUpIntervalMs,
    });

    // Las lecturas posteriores al commit van contra persistence, no contra los repositorios cacheados: deben ver el estado ya confirmado.
    const realtimeHub = realtimeConfig.enabled ? new RealtimeHub(persistence.groupMembershipRepository) : undefined;
    if (realtimeHub) {
        eventBus.subscribe(
            new RealtimeEventForwarder(
                realtimeHub,
                persistence.accountRepository,
                new BudgetExceededDetector(
                    persistence.budgetRepository,
                    persistence.expenseRepository,
                    new CategoryResolver(persistence.ownCategoryRepository, persistence.expenseCategoryRepository),
                ),
            ),
        );
    }

    let supportProcessor: AccountSupportProcessor | undefined;
    const app = createApp({
        bodyLimitBytes: httpLimits.bodyLimitBytes,
        accountRepository: persistence.accountRepository,
        movementRepository: persistence.movementRepository,
        installmentPurchaseRepository: persistence.installmentPurchaseRepository,
        groupRepository: persistence.groupRepository,
        groupMembershipRepository: cache.repositories.groupMembershipRepository,
        householdInvitationRepository: persistence.householdInvitationRepository,
        expenseCategoryRepository: cache.repositories.expenseCategoryRepository,
        ownCategoryRepository: persistence.ownCategoryRepository,
        expenseRepository: cache.repositories.expenseRepository,
        expenseParticipationRepository: cache.repositories.expenseParticipationRepository,
        expenseRequestRepository: persistence.expenseRequestRepository,
        settlementRepository: cache.repositories.settlementRepository,
        settlementHistoryRepository: persistence.settlementHistoryRepository,
        notificationRepository: persistence.notificationRepository,
        settlementEvents,
        budgetRepository: cache.repositories.budgetRepository,
        crossBalanceRepository: cache.repositories.crossBalanceRepository,
        loanRepository: cache.repositories.loanRepository,
        loanPaymentRepository: persistence.loanPaymentRepository,
        investmentRepository: persistence.investmentRepository,
        investmentContributionRepository: persistence.investmentContributionRepository,
        investmentReturnRepository: persistence.investmentReturnRepository,
        shoppingListRepository: persistence.shoppingListRepository,
        contactRepository: persistence.contactRepository,
        feedbackRepository: persistence.feedbackRepository,
        releaseNoteRepository: persistence.releaseNoteRepository,
        feedbackThrottle: new FeedbackThrottle(attemptStore),
        writeQuota:
            usageLimits.writeQuotaPerDay > 0 ? new WriteQuota(attemptStore, usageLimits.writeQuotaPerDay) : undefined,
        registerThrottle: new RegisterThrottle(attemptStore, usageLimits.register),
        supportRequestRepository: persistence.supportRequestRepository,
        accountSupport: {
            mail: accountEmail.support,
            bind: (processor) => {
                supportProcessor = processor;
            },
        },
        recurringPaymentRepository: persistence.recurringPaymentRepository,
        refreshSessionRepository: persistence.refreshSessionRepository,
        accountTokenRepository: persistence.accountTokenRepository,
        accountEmail: {
            dispatcher: new QueueAccountEmailDispatcher(queueRuntime.queue, queueConfig.enqueueTimeoutMs),
            throttle: accountEmail.throttle,
            changeCodeKey,
        },
        userPreferencesRepository: persistence.userPreferencesRepository,
        personalDebtRepository: persistence.personalDebtRepository,
        debtCollectionRepository: persistence.debtCollectionRepository,
        householdDebtRepository: cache.repositories.householdDebtRepository,
        householdDebtCollectionRepository: persistence.householdDebtCollectionRepository,
        reportCache: cache.reportCache,
        groupViewCache: cache.groupViewCache,
        trustProxy,
        reportDataRepository: persistence.reportDataRepository,
        computePool: compute,
        eventRepository: persistence.eventRepository,
        auditLogRepository: persistence.auditLogRepository,
        securityAuditRepository: persistence.securityAuditRepository,
        securityAuditSubjectKey: auditSubjectKey ?? jwtConfig.secret.bytes(),
        eventBus,
        realtime: realtimeHub,
        householdProjectionRepository: persistence.householdProjectionRepository,
        projectionRunner,
        unitOfWork: cache.unitOfWork,
        health: {
            database: config.driver === "postgres" ? () => persistence.ping() : undefined,
            redis: redisClient ? () => redisClient.ping() : undefined,
            cache: () => cache.health(),
            queue: async () => ({ driver: queueRuntime.queue.driver, ...(await queueRuntime.queue.stats()) }),
            compute: () => compute.stats(),
        },
        metrics: metricsConfig.token
            ? {
                  token: metricsConfig.token,
                  read: () => ({
                      cache: {
                          enabled: cache.health() !== "disabled",
                          mode: cache.mode(),
                          health: cache.health(),
                          ...cache.stats(),
                      },
                      pool: persistence.poolStats(),
                  }),
              }
            : undefined,
        cacheOutcomes: cacheConfig.debugHeader ? cache.outcomes : undefined,
        invitationThrottle: new InvitationThrottle(attemptStore, usageLimits.invitation),
        google: googleConfig && {
            provider: createGoogleIdentityProvider(googleConfig),
            publicUrl: googleConfig.publicUrl,
            stateKey: deriveGoogleFlowKey(jwtConfig.secret.bytes()),
            rateLimitPerIp: googleConfig.rateLimitPerIp,
            attempts: attemptStore,
        },
        auth: {
            userRepository: persistence.userRepository,
            passwordHasher,
            tokenService,
            loginThrottle: new LoginThrottle(attemptStore, loginRateLimit),
            tokenRevocations,
            jwtClockToleranceSeconds: jwtConfig.clockToleranceSeconds,
            sessions: {
                config: sessionConfig,
                refreshThrottle: new RefreshThrottle(attemptStore, refreshRateLimit),
                cookieSecure: cookieConfig.secure,
                allowCredentials: cookieConfig.allowCredentials,
            },
        },
    });

    const server = app.listen(port, () => {
        const address = server.address();
        const boundPort = typeof address === "object" && address !== null ? address.port : port;
        log.info("server_started", { driver: config.driver, port: boundPort, pid: process.pid });
    });

    let realtimeServer: { close(): Promise<void> } | undefined;
    if (realtimeHub) {
        const authenticateToken = createTokenAuthenticator({
            tokenService,
            userRepository: persistence.userRepository,
            revocations: tokenRevocations,
        });
        realtimeServer = attachRealtimeServer(server, {
            config: realtimeConfig,
            hub: realtimeHub,
            authenticateToken: async (token) => {
                const { user, tokenId, expiresAt } = await authenticateToken(token);
                return { userId: user.id, tokenId, expiresAt };
            },
        });
    } else {
        rejectRealtimeUpgrades(server);
    }

    // Va en el proceso de la API y no en la cola: el estado está en la base y un reinicio no pierde plazos.
    const supportSweeper = new NotificationReconciler({
        label: "account_support",
        intervalMs: SUPPORT_SWEEP_INTERVAL_MS,
        run: ({ stopping }) =>
            supportProcessor?.run({ shouldStop: stopping }) ??
            Promise.resolve({ found: 0, enqueued: 0, duplicates: 0, failed: 0 }),
    });
    supportSweeper.start();

    // Con el proceso suspendido no corre nada: por eso hay una pasada al arrancar además del temporizador.
    const retentionSweeper = createRetentionSweeper(
        new RunDataRetention(persistence.dataRetentionRepository, queueRuntime.queue),
    );
    if (retentionConfig.enabled) retentionSweeper.start();

    // La puesta al día inicial corre en segundo plano: un fallo se registra y el API sigue en pie.
    projectionRunner.start();

    // El worker embebido no espera a Redis: si esta caido avisa y reintenta, y el API sigue en pie.
    const zones = new PreferencesTimeZoneResolver(persistence.userPreferencesRepository);
    const worker = queueConfig.embeddedWorker ? queueRuntime.createWorker() : undefined;
    // El handler y el barrido leen de persistence, no de cache.repositories: el worker escribe fuera de la UoW cacheada.
    const notifications = worker
        ? createNotificationBackground({
              config: notificationConfig,
              queue: queueRuntime.queue,
              notifications: persistence.notificationRepository,
              accounts: persistence.accountRepository,
              purchases: persistence.installmentPurchaseRepository,
              users: persistence.userRepository,
              preferences: persistence.userPreferencesRepository,
              enqueueTimeoutMs: queueConfig.enqueueTimeoutMs,
              unitOfWork: persistence.unitOfWork,
              zones,
          }).background
        : undefined;
    const background = notifications
        ? composeBackground([notifications, createMailMonitor(accountEmail.mailer)])
        : undefined;
    if (worker) {
        registerJobHandlers(worker, {
            history: persistence.settlementHistoryRepository,
            settlements: persistence.settlementRepository,
            notifications: persistence.notificationRepository,
            users: persistence.userRepository,
            accounts: persistence.accountRepository,
            purchases: persistence.installmentPurchaseRepository,
            zones,
            preferences: persistence.userPreferencesRepository,
            paymentReminders: {
                users: persistence.userRepository,
                accounts: persistence.accountRepository,
                movements: persistence.movementRepository,
                purchases: persistence.installmentPurchaseRepository,
                recurringPayments: persistence.recurringPaymentRepository,
                notifications: persistence.notificationRepository,
                preferences: persistence.userPreferencesRepository,
                personalDebts: persistence.personalDebtRepository,
                contacts: persistence.contactRepository,
                householdDebts: persistence.householdDebtRepository,
                memberships: persistence.groupMembershipRepository,
                groups: persistence.groupRepository,
                unitOfWork: persistence.unitOfWork,
                zones,
            },
            accountEmail: accountEmail.handler,
            charge: createChargeInstallment({
                purchases: persistence.installmentPurchaseRepository,
                movements: persistence.movementRepository,
                accounts: persistence.accountRepository,
                events: persistence.eventRepository,
                auditLogs: persistence.auditLogRepository,
                unitOfWork: persistence.unitOfWork,
                debts: persistence.personalDebtRepository,
                bus: eventBus,
                zones,
            }),
        });
        worker
            .start()
            .then(() => {
                background?.start();
            })
            .catch((error: unknown) => {
                log.error("embedded_worker_failed", { error: describeFailure(error) });
            });
    }

    const shutdown = createShutdown({
        label: "server",
        forcedExitMs: Math.max(
            MIN_FORCED_EXIT_MS,
            Math.max(queueConfig.shutdownTimeoutMs, computeConfig.shutdownTimeoutMs) + FORCED_EXIT_MARGIN_MS,
        ),
        steps: serverShutdownSteps({
            realtime: realtimeServer,
            closeHttp: () =>
                new Promise<void>((resolve) => {
                    server.close(() => {
                        log.info("server_closed", { pid: process.pid });
                        resolve();
                    });
                }),
            projections: projectionRunner,
            background: composeBackground([
                supportSweeper,
                retentionSweeper,
                // Los barridos lanzados por una petición no pasan por el temporizador.
                { start: () => undefined, stop: () => supportProcessor?.stop() ?? Promise.resolve() },
                ...(background ? [background] : []),
            ]),
            worker,
            compute,
            queue: queueRuntime,
            redis,
            persistence,
        }),
        exit: (code) => process.exit(code),
        describe: describeFailure,
    });
    installProcessHandlers({ shutdown, exit: (code) => process.exit(code) });

    server.once("error", (error) => {
        log.error("server_listen_failed", { error: describeFailure(error) });
        void shutdown("listen failure", 1);
    });

    process.on("SIGTERM", () => {
        void shutdown("SIGTERM");
    });
    process.on("SIGINT", () => {
        void shutdown("SIGINT");
    });
}

main().catch((error: unknown) => {
    log.error("server_startup_failed", { error: describeFailure(error) });
    process.exit(1);
});
