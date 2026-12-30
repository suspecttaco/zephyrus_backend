// Helpers compartidos para la suite de tests (CRUD de cuentas y movimientos
// sobre HTTP real, aislamiento en memoria y cancelación MSI). No es un test:
// no matchea el glob `tests/*.test.ts`.
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { Express } from "express";
import { createApp } from "../src/presentation/app.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import type { AppDependencies } from "../src/presentation/app.js";
import { defaultAuthDependencies } from "./support/app-auth-defaults.js";
import { MemoryTokenRevocationStore } from "../src/application/memory-token-revocation-store.js";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import type { DomainEventHandler } from "../src/application/domain-event-bus.js";
import { BudgetExceededDetector } from "../src/application/realtime/budget-exceeded-detector.js";
import { RealtimeEventForwarder } from "../src/application/realtime/realtime-event-forwarder.js";
import { RealtimeHub } from "../src/application/realtime/realtime-hub.js";
import { createTokenAuthenticator } from "../src/presentation/authenticate.js";
import { categoryResolver } from "./support/category-resolver.js";
import { attachRealtimeServer, rejectRealtimeUpgrades } from "../src/presentation/realtime/realtime-server.js";
import type { RealtimeServer, RealtimeServerConfig } from "../src/presentation/realtime/realtime-server.js";

export { createMemoryRepositories };
import { DEMO_FIXTURE_USER_ID } from "../src/application/request-context.js";
import { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { InMemoryAccountRepository } from "../src/infrastructure/memory/in-memory-account-repository.js";
import type { Account as AccountEntity } from "../src/domain/entities/account.js";
import type { CutOffAccountBatchQuery, IAccountRepository } from "../src/domain/repositories/account-repository.js";
import type { SnapshotCapable } from "../src/infrastructure/memory/memory-store.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { AccountType, UserRole } from "../src/domain/enums.js";
import { todayIn } from "../src/application/business-date.js";
import { addDays } from "../src/domain/civil-date.js";
import { makeUser } from "./support/auth-support.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";

export { DEMO_FIXTURE_USER_ID };

export type MemoryRepositories = ReturnType<typeof createMemoryRepositories>;

export interface RealtimeTestOptions {
    // false reproduce WS_ENABLED=false: sin canal, pero con el rechazo 404 de los Upgrade.
    enabled?: boolean;
    config?: Partial<RealtimeServerConfig>;
    now?: () => number;
    // Para provocar un fallo de entrega: sustituye al reenviador de eventos de dominio.
    forwarder?: (hub: RealtimeHub) => DomainEventHandler;
}

export interface RealtimeTestHandle {
    hub: RealtimeHub;
    server: RealtimeServer;
    wsURL: string;
    tokenFor: (userId: string) => Promise<string>;
}

export interface TestApp {
    app: Express;
    baseURL: string;
    repos: MemoryRepositories;
    realtime?: RealtimeTestHandle;
    close: () => Promise<void>;
    // Llama a /api/v1<path> con el token del usuario demo, que se crea al primer uso.
    api: (path: string, init?: RequestInit) => Promise<Response>;
}

async function listen(app: Express): Promise<{ server: Server; port: number }> {
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
        server.once("listening", () => {
            resolve();
        });
        server.once("error", reject);
    });
    const address = server.address();
    if (typeof address !== "object" || address === null) {
        throw new Error("failed to bind test server");
    }
    return { server, port: address.port };
}

// Levanta una app Express con los repositorios indicados en un puerto
// efímero (HTTP real: middlewares, serialización, errores).
// Con el reloj real, las pruebas de compras a plazos fallaban el dia 10 de cada mes: usan tarjetas con corte el 10 y
// una compra hecha el dia del corte entra al ciclo siguiente, asi que pagar la mensualidad ese mismo dia da 409.
// El reloj de la aplicacion avanza un dia solo en ese caso; adelantar (y no retrasar) mantiene las filas con fecha
// real en el pasado de la aplicacion, y el dia 11 nunca cruza de mes.
const TEST_CUT_OFF_DAY = 10;
const DAY_MS = 86_400_000;

function offsetForRealDay(real: Date): number {
    return todayIn(real, DEFAULT_TIME_ZONE).day === TEST_CUT_OFF_DAY ? DAY_MS : 0;
}

export async function startTestAppWith(
    repos: MemoryRepositories,
    overrides?: Partial<AppDependencies>,
    extras: { realtime?: RealtimeTestOptions } = {},
): Promise<TestApp> {
    const baseAuth = overrides?.auth ?? defaultAuthDependencies(repos.userRepository);
    const realtimeOn = extras.realtime !== undefined && extras.realtime.enabled !== false;
    const auth = realtimeOn
        ? { ...baseAuth, tokenRevocations: baseAuth.tokenRevocations ?? new MemoryTokenRevocationStore() }
        : baseAuth;
    const eventBus = overrides?.eventBus ?? new DomainEventBus();
    const clockOffsetMs = offsetForRealDay(new Date());
    const hub = realtimeOn ? new RealtimeHub(repos.groupMembershipRepository) : undefined;
    const projectionRunner =
        overrides?.projectionRunner ??
        new HouseholdProjectionRunner({
            events: overrides?.eventRepository ?? repos.eventRepository,
            projection: overrides?.householdProjectionRepository ?? repos.householdProjectionRepository,
            unitOfWork: overrides?.unitOfWork ?? repos.unitOfWork,
        });
    const app = createApp({
        computePool: new InlineComputePool(),
        ...repos,
        eventBus,
        now: () => new Date(Date.now() + clockOffsetMs),
        ...overrides,
        projectionRunner,
        auth,
        ...(hub ? { realtime: hub } : {}),
    });
    const { server, port } = await listen(app);
    const baseURL = `http://127.0.0.1:${String(port)}`;
    let realtime: RealtimeTestHandle | undefined;
    if (extras.realtime && !hub) rejectRealtimeUpgrades(server);
    if (extras.realtime && hub) {
        eventBus.subscribe(
            extras.realtime.forwarder?.(hub) ??
                new RealtimeEventForwarder(
                    hub,
                    repos.accountRepository,
                    new BudgetExceededDetector(
                        repos.budgetRepository,
                        repos.expenseRepository,
                        categoryResolver(repos),
                    ),
                ),
        );
        const authenticate = createTokenAuthenticator({
            tokenService: auth.tokenService,
            userRepository: auth.userRepository,
            revocations: auth.tokenRevocations ?? new MemoryTokenRevocationStore(),
        });
        const wsServer = attachRealtimeServer(server, {
            config: {
                heartbeatIntervalMs: 30_000,
                maxConnectionsPerUser: 5,
                maxBufferedBytes: 1_048_576,
                allowedOrigins: [],
                ...extras.realtime.config,
            },
            hub,
            now: extras.realtime.now,
            authenticateToken: async (token) => {
                const { user, tokenId, expiresAt } = await authenticate(token);
                return { userId: user.id, tokenId, expiresAt };
            },
        });
        realtime = {
            hub,
            server: wsServer,
            wsURL: `ws://127.0.0.1:${String(port)}/api/v1/ws`,
            tokenFor: async (userId) => {
                if (!(await repos.userRepository.findById(userId))) {
                    await repos.userRepository.save(makeUser({ id: userId, role: UserRole.MEMBER }));
                }
                return (await auth.tokenService.sign(userId)).accessToken;
            },
        };
    }
    let token: string | undefined;
    const demoToken = async (): Promise<string> => {
        if (token === undefined) {
            if (!(await repos.userRepository.findById(DEMO_FIXTURE_USER_ID))) {
                await repos.userRepository.save(makeUser({ id: DEMO_FIXTURE_USER_ID, role: UserRole.MEMBER }));
            }
            token = (await auth.tokenService.sign(DEMO_FIXTURE_USER_ID)).accessToken;
        }
        return token;
    };
    return {
        app,
        baseURL,
        repos,
        realtime,
        api: async (path, init = {}) => {
            const headers = new Headers(init.headers);
            headers.set("authorization", `Bearer ${await demoToken()}`);
            return fetch(`${baseURL}/api/v1${path}`, { ...init, headers });
        },
        close: async () => {
            await realtime?.server.close();
            await new Promise<void>((resolve, reject) => {
                server.close((error) => {
                    if (error) {
                        reject(error);
                    } else {
                        resolve();
                    }
                });
            });
            // La proyección sigue tras la respuesta: sin esperarla, choca con el TRUNCATE de la prueba siguiente.
            await projectionRunner.idle();
        },
    };
}

// Atajo con repositorios nuevos y aislados.
export async function startTestApp(
    overrides?: Partial<AppDependencies>,
    extras?: { realtime?: RealtimeTestOptions },
): Promise<TestApp> {
    return startTestAppWith(createMemoryRepositories(), overrides, extras);
}

// fetch tipa Response.json() como Promise<unknown>; esta lectura devuelve
// un objeto plano para las aserciones sin casts inline.
export async function readJson(response: Response): Promise<Record<string, unknown>> {
    return (await response.json()) as Record<string, unknown>;
}

// Repositorio de cuentas whose findById siempre falla: para provocar un
// 500 genérico y comprobar que la respuesta no expone el error.
export class ExplodingAccountRepository extends InMemoryAccountRepository {
    override findById(_id: string): Promise<AccountEntity | null> {
        throw new Error("secret database password: hunter2");
    }
}

// Decorador de repositorio de cuentas que falla al guardar una cuenta
// específica: simula un fallo a mitad de una operación (p. ej. el save
// de la destino en una transferencia). Delega el resto y soporta
// snapshot/rollback para la unidad de cambios.
export class FailOnAccountSaveRepository implements IAccountRepository, SnapshotCapable {
    constructor(
        private readonly inner: InMemoryAccountRepository,
        private readonly failOnId: string,
    ) {}

    findById(id: string): Promise<AccountEntity | null> {
        return this.inner.findById(id);
    }

    findByUser(userId: string): Promise<AccountEntity[]> {
        return this.inner.findByUser(userId);
    }

    findForUpdate(ids: readonly string[]): Promise<AccountEntity[]> {
        return this.inner.findForUpdate(ids);
    }

    findCreditWithCutOff(query: CutOffAccountBatchQuery): Promise<AccountEntity[]> {
        return this.inner.findCreditWithCutOff(query);
    }

    findOwnerIds(accountIds: readonly string[]): Promise<Map<string, string>> {
        return this.inner.findOwnerIds(accountIds);
    }

    async save(account: AccountEntity): Promise<void> {
        if (account.id === this.failOnId) {
            throw new Error("injected failure on account save");
        }
        return this.inner.save(account);
    }

    deleteByUser(userId: string): Promise<void> {
        return this.inner.deleteByUser(userId);
    }

    delete(id: string): Promise<void> {
        return this.inner.delete(id);
    }

    snapshot(): void {
        this.inner.snapshot();
    }

    rollback(): void {
        this.inner.rollback();
    }
}

export interface SeedAccountProps {
    userId?: string;
    name: string;
    type: AccountType;
    creditLimitInCents?: number;
    cutOffDay?: number;
    paymentDueDays?: number;
}

// Crea una cuenta directamente en el repositorio (sin HTTP), con el
// dueño acordado por defecto. Sirve para fixtures y cuentas ajenas.
export async function seedAccount(repos: MemoryRepositories, props: SeedAccountProps): Promise<AccountEntity> {
    const account = Account.create({
        id: randomUUID(),
        userId: props.userId ?? DEMO_FIXTURE_USER_ID,
        name: props.name,
        type: props.type,
        creditLimitInCents: props.creditLimitInCents,
        cutOffDay: props.cutOffDay,
        paymentDueDays: props.paymentDueDays,
    });
    await repos.accountRepository.save(account);
    return account;
}

export interface SeedInstallmentPurchaseProps {
    accountId: string;
    description: string;
    totalAmountInCents: number;
    totalInstallments: number;
    monthlyPaymentInCents: number;
}

// Crea una compra a MSI directamente en el repositorio (sin HTTP).
export async function seedInstallmentPurchase(
    repos: MemoryRepositories,
    props: SeedInstallmentPurchaseProps,
): Promise<InstallmentPurchase> {
    const card = await repos.accountRepository.findById(props.accountId);
    // Comprada «ayer»: el primer cargo cae en el corte en curso y pagar es posible hoy sin depender del dia real.
    const today = addDays(todayIn(new Date(), DEFAULT_TIME_ZONE), -1);
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: props.accountId,
        description: props.description,
        totalAmountInCents: props.totalAmountInCents,
        totalInstallments: props.totalInstallments,
        monthlyPaymentInCents: props.monthlyPaymentInCents,
        schedule: { chargeDay: card?.cutOffDay ?? today.day, today, cycle: null },
    });
    if (card?.type === AccountType.CREDIT) {
        card.reserveCredit(purchase.remainingDebt);
        await repos.accountRepository.save(card);
    }
    await repos.installmentPurchaseRepository.save(purchase);
    return purchase;
}
