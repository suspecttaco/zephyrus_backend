import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AdvanceInstallments } from "../../src/application/use-cases/advance-installments.js";
import type { UnitOfWork } from "../../src/application/unit-of-work.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { effectiveHouseholdAdminIds } from "../../src/application/household-admins.js";
import { addDays } from "../../src/domain/civil-date.js";
import { todayIn } from "../../src/application/business-date.js";
import { ScheduleInstallmentCharges } from "../../src/application/use-cases/installment-purchases/schedule-installment-charges.js";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/memory-job-queue.js";
import { ChargeInstallment } from "../../src/application/use-cases/installment-purchases/charge-installment.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { GroupRole, PurchaseCycle, UserRole } from "../../src/domain/enums.js";
import { BusinessConflictError, InvalidInstallmentPurchaseError } from "../../src/domain/errors.js";
import type { IAccountRepository } from "../../src/domain/repositories/account-repository.js";
import type { IExpenseCategoryRepository } from "../../src/domain/repositories/expense-category-repository.js";
import type { IExpenseParticipationRepository } from "../../src/domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../src/domain/repositories/expense-repository.js";
import type { IGroupMembershipRepository } from "../../src/domain/repositories/group-membership-repository.js";
import type { IHouseholdInvitationRepository } from "../../src/domain/repositories/household-invitation-repository.js";
import type { IGroupRepository } from "../../src/domain/repositories/group-repository.js";
import type { IInstallmentPurchaseRepository } from "../../src/domain/repositories/installment-purchase-repository.js";
import type { IUserRepository } from "../../src/domain/repositories/user-repository.js";
import type { IMovementRepository } from "../../src/domain/repositories/movement-repository.js";
import type { ISettlementHistoryRepository } from "../../src/domain/repositories/settlement-history-repository.js";
import type { ISettlementRepository } from "../../src/domain/repositories/settlement-repository.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

export type Body = Record<string, unknown>;

export interface Reply {
    status: number;
    body: Body;
}

export interface RaceRepositories {
    accountRepository: IAccountRepository;
    movementRepository: IMovementRepository;
    installmentPurchaseRepository: IInstallmentPurchaseRepository;
    userRepository: IUserRepository;
    groupRepository: IGroupRepository;
    groupMembershipRepository: IGroupMembershipRepository;
    householdInvitationRepository: IHouseholdInvitationRepository;
    expenseRepository: IExpenseRepository;
    expenseParticipationRepository: IExpenseParticipationRepository;
    expenseCategoryRepository: IExpenseCategoryRepository;
    settlementRepository: ISettlementRepository;
    settlementHistoryRepository: ISettlementHistoryRepository;
    unitOfWork: UnitOfWork;
}

// Rutas de cuentas, movimientos y compras a meses; cada escenario opera con un usuario nuevo y su token.
export interface AccountRoutes {
    name: string;
    token: (h: RaceHarness) => Promise<string>;
    accounts: string;
    account: (accountId: string) => string;
    movements: (accountId: string) => string;
    movement: (accountId: string, movementId: string) => string;
    cancelPurchase: (purchaseId: string) => string;
}

export const v1Routes: AccountRoutes = {
    name: "v1",
    token: async (h) => (await h.addUser()).token,
    accounts: "/api/v1/cuentas",
    account: (accountId) => `/api/v1/cuentas/${accountId}`,
    movements: (accountId) => `/api/v1/cuentas/${accountId}/movimientos`,
    movement: (accountId, movementId) => `/api/v1/cuentas/${accountId}/movimientos/${movementId}`,
    cancelPurchase: (purchaseId) => `/api/v1/compras-plazos/${purchaseId}/cancelar`,
};

export interface RaceActor {
    id: string;
    token: string;
}

export interface RaceHarness {
    send: (method: string, path: string, options?: { token?: string; body?: unknown }) => Promise<Reply>;
    repos: RaceRepositories;
    routes: AccountRoutes;
    addUser: (role?: UserRole) => Promise<RaceActor>;
    retries: () => number;
}

export interface RaceBackend {
    harness: RaceHarness;
    close: () => Promise<void>;
}

export type RaceBackendFactory = (options: { degradeLocks: boolean }) => Promise<RaceBackend>;

interface Scenario {
    id: string;
    title: string;
    rounds: number;
    run: (h: RaceHarness, round: number) => Promise<void>;
}

const N = 10;
const PASSWORD = "Abcdef123!x";
const API = "/api/v1";

const count = (replies: readonly Reply[], status: number): number =>
    replies.filter((reply) => reply.status === status).length;
const statuses = (replies: readonly Reply[]): number[] => replies.map((reply) => reply.status).sort((a, b) => a - b);
const many = <T>(size: number, make: (index: number) => Promise<T>): Promise<T[]> =>
    Promise.all(Array.from({ length: size }, (_, index) => make(index)));
const idOf = (reply: Reply): string => reply.body.id as string;

async function accountApi(h: RaceHarness) {
    const token = await h.routes.token(h);
    const send = (method: string, path: string, body?: unknown) => h.send(method, path, { token, body });
    const create = async (body: Body): Promise<string> => {
        const reply = await send("POST", h.routes.accounts, body);
        assert.equal(reply.status, 201);
        return idOf(reply);
    };
    return {
        send,
        create,
        balance: async (accountId: string): Promise<number> =>
            (await send("GET", h.routes.account(accountId))).body.balanceInCents as number,
        move: (accountId: string, body: Body) =>
            send("POST", h.routes.movements(accountId), { description: "movimiento", ...body }),
        debit: async (funds = 0): Promise<string> => {
            const id = await create({ name: "Cuenta", type: "DEBIT" });
            if (funds > 0) {
                const income = await send("POST", h.routes.movements(id), {
                    type: "INCOME",
                    amountInCents: funds,
                    description: "fondeo",
                });
                assert.equal(income.status, 201);
            }
            return id;
        },
        movementCount: async (accountId: string): Promise<number> =>
            (await h.repos.movementRepository.findByAccount(accountId)).length,
        accountExists: async (accountId: string): Promise<boolean> =>
            (await h.repos.accountRepository.findById(accountId)) !== null,
    };
}

// Comprada «ayer» (o hace `daysAgo` dias): con reserva, igual que el alta real; el primer cargo cae en el corte en curso.
async function newPurchase(
    h: RaceHarness,
    accountId: string,
    installments: number,
    daysAgo = 1,
): Promise<InstallmentPurchase> {
    const card = await h.repos.accountRepository.findById(accountId);
    assert.ok(card, "tarjeta inexistente");
    const today = addDays(todayIn(new Date(), DEFAULT_TIME_ZONE), -daysAgo);
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId,
        description: "Televisor",
        totalAmountInCents: 10_000 * installments,
        totalInstallments: installments,
        monthlyPaymentInCents: 10_000,
        schedule: { chargeDay: card.cutOffDay ?? today.day, today, cycle: PurchaseCycle.NEXT },
    });
    card.reserveCredit(purchase.remainingDebt);
    await h.repos.accountRepository.save(card);
    await h.repos.installmentPurchaseRepository.save(purchase);
    return purchase;
}

async function reserved(h: RaceHarness, accountId: string): Promise<number> {
    return (await h.repos.accountRepository.findById(accountId))?.installmentReserved.amountInCents ?? -1;
}

function installmentUseCases(h: RaceHarness) {
    const { installmentPurchaseRepository, movementRepository, accountRepository, unitOfWork } = h.repos;
    const charge = new ChargeInstallment(
        installmentPurchaseRepository,
        movementRepository,
        accountRepository,
        unitOfWork,
    );
    return {
        // El cargo de la mensualidad vigente, que exige que algo quede por cargar.
        chargeDue: {
            execute: async ({ purchaseId }: { purchaseId: string }) => {
                const seen = await installmentPurchaseRepository.findById(purchaseId);
                const { charged } = await charge.execute({
                    purchaseId,
                    installmentNumber: (seen?.paidInstallments ?? 0) + 1,
                    now: new Date(),
                });
                if (charged === 0) throw new InvalidInstallmentPurchaseError("nothing to charge");
            },
        },
        advance: new AdvanceInstallments(
            installmentPurchaseRepository,
            movementRepository,
            accountRepository,
            unitOfWork,
        ),
        charge,
    };
}

type Outcome = "applied" | "rejected";

async function outcome(operation: Promise<unknown>): Promise<Outcome> {
    try {
        await operation;
        return "applied";
    } catch (error) {
        assert.ok(
            error instanceof InvalidInstallmentPurchaseError || error instanceof BusinessConflictError,
            `rechazo inesperado: ${String(error)}`,
        );
        return "rejected";
    }
}

type AccountApi = Awaited<ReturnType<typeof accountApi>>;

async function creditAccount(api: AccountApi): Promise<string> {
    return api.create({ name: "Tarjeta", type: "CREDIT", creditLimitInCents: 1_000_000, cutOffDay: 5 });
}

async function generated(h: RaceHarness, accountId: string, purchaseId: string): Promise<number> {
    return (await h.repos.movementRepository.findByAccount(accountId)).filter(
        (movement) => movement.installmentPurchaseId === purchaseId,
    ).length;
}

interface Household {
    owner: RaceActor;
    group: string;
}

async function household(h: RaceHarness, members: [RaceActor, string][] = []): Promise<Household> {
    const owner = await h.addUser();
    const created = await h.send("POST", `${API}/grupohogares`, { token: owner.token, body: { name: "Casa" } });
    assert.equal(created.status, 201);
    const group = idOf(created);
    for (const [member, role] of members) {
        await h.repos.groupMembershipRepository.insert(
            new GroupMembership({ groupId: group, userId: member.id, role: GroupRole[role as keyof typeof GroupRole] }),
        );
    }
    return { owner, group };
}

async function categoryId(h: RaceHarness): Promise<string> {
    return (await h.repos.expenseCategoryRepository.list({ page: 1, limit: 1 })).items[0].id;
}

const expenseBody = (group: string, category: string, split: [RaceActor, number][], amountInCents?: number): Body => ({
    groupId: group,
    categoryId: category,
    description: "Compra",
    amountInCents: amountInCents ?? split.reduce((sum, [, cents]) => sum + cents, 0),
    split: split.map(([actor, cents]) => ({ userId: actor.id, amountInCents: cents })),
});

const LEAKS = /constraint|duplicate key|violates|sqlstate|uq_|fk_|\bpg_|unique/i;

function assertOpaqueConflicts(replies: readonly Reply[]): void {
    for (const reply of replies.filter((candidate) => candidate.status === 409)) {
        assert.equal((reply.body.error as Body | undefined)?.code, "conflict");
        assert.doesNotMatch(JSON.stringify(reply.body), LEAKS);
    }
}

async function invite(h: RaceHarness, { owner, group }: Household): Promise<{ id: string; code: string }> {
    const reply = await h.send("POST", `${API}/grupohogares/${group}/invitaciones`, { token: owner.token, body: {} });
    assert.equal(reply.status, 201);
    return { id: idOf(reply), code: reply.body.code as string };
}

const accept = (h: RaceHarness, actor: RaceActor, code: string): Promise<Reply> =>
    h.send("POST", `${API}/invitaciones/aceptar`, { token: actor.token, body: { code } });

const membersOf = async (h: RaceHarness, group: string): Promise<number> =>
    (await h.repos.groupMembershipRepository.findByGroup(group)).length;

const adminCount = async (h: RaceHarness, group: string): Promise<number> =>
    (await h.repos.groupMembershipRepository.findByGroup(group)).filter((member) => member.isAdmin()).length;

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, index) => from + index);
const folioNumber = (folio: unknown): number => Number(String(folio).replace("GAS-", ""));

const EXPENSE_PATHS: [string, "split" | "participants"][] = [
    ["/gastos", "split"],
    ["/gastos/repartir", "participants"],
];

// Reparte las altas entre los dos caminos que crean un gasto.
function createViaPath(
    h: RaceHarness,
    owner: RaceActor,
    group: string,
    category: string,
    index: number,
): Promise<Reply> {
    const [path, shape] = EXPENSE_PATHS[index % EXPENSE_PATHS.length];
    const body =
        shape === "split"
            ? expenseBody(group, category, [[owner, 100]])
            : {
                  groupId: group,
                  categoryId: category,
                  description: "Compra",
                  amountInCents: 100,
                  splitType: "equal",
                  participants: [{ userId: owner.id }],
              };
    return h.send("POST", `${API}${path}`, { token: owner.token, body });
}

const foliosOf = (replies: readonly Reply[]): number[] =>
    replies.map((reply) => folioNumber(reply.body.folio)).sort((a, b) => a - b);

async function storedFolios(h: RaceHarness, group: string): Promise<number[]> {
    const rows = await h.repos.expenseRepository.listByGroup(group);
    return rows.map((expense) => expense.folio).sort((a, b) => a - b);
}

const SCENARIOS: Scenario[] = [
    {
        id: "S1",
        title: "diez gastos de 30 sobre un saldo de 100 aceptan tres, rechazan siete y dejan saldo 10",
        rounds: 1,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await api.debit(100);
            const replies = await many(N, () => api.move(account, { type: "EXPENSE", amountInCents: 30 }));
            assert.equal(count(replies, 201), 3);
            assert.equal(count(replies, 409), 7);
            assert.equal(await api.balance(account), 10);
            assert.equal(await api.movementCount(account), 4);
        },
    },
    {
        id: "S2",
        title: "seis transferencias de 30 desde una cuenta con 100 aceptan tres y conservan la suma",
        rounds: 1,
        run: async (h) => {
            const api = await accountApi(h);
            const source = await api.debit(100);
            const target = await api.debit();
            const replies = await many(6, () =>
                api.move(source, { type: "TRANSFER", amountInCents: 30, destinationAccountId: target }),
            );
            assert.equal(count(replies, 201), 3);
            assert.equal(count(replies, 409), 3);
            assert.equal(await api.balance(source), 10);
            assert.equal(await api.balance(target), 90);
            assert.equal(await api.movementCount(source), 4);
        },
    },
    {
        id: "S3",
        title: "transferencias en sentidos opuestos entre las mismas cuentas terminan todas y conservan la suma",
        rounds: 3,
        run: async (h) => {
            const api = await accountApi(h);
            const first = await api.debit(100);
            const second = await api.debit(100);
            const before = h.retries();
            const replies = await Promise.all([
                ...Array.from({ length: 5 }, () =>
                    api.move(first, { type: "TRANSFER", amountInCents: 10, destinationAccountId: second }),
                ),
                ...Array.from({ length: 5 }, () =>
                    api.move(second, { type: "TRANSFER", amountInCents: 10, destinationAccountId: first }),
                ),
            ]);
            assert.equal(count(replies, 201), N);
            assert.equal((await api.balance(first)) + (await api.balance(second)), 200);
            assert.equal(h.retries(), before);
        },
    },
    {
        id: "S4",
        title: "diez ingresos de 10 sobre la misma cuenta se aceptan todos y suman 100 sin reintentos",
        rounds: 3,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await api.debit();
            const before = h.retries();
            const replies = await many(N, () => api.move(account, { type: "INCOME", amountInCents: 10 }));
            assert.equal(count(replies, 201), N);
            assert.equal(await api.balance(account), 100);
            assert.equal(await api.movementCount(account), N);
            assert.equal(h.retries(), before);
        },
    },
    {
        id: "S5",
        title: "diez gastos de 30 con un limite de credito de 100 aceptan tres y la deuda no pasa del limite",
        rounds: 1,
        run: async (h) => {
            const api = await accountApi(h);
            const card = await api.create({ name: "Tarjeta", type: "CREDIT", creditLimitInCents: 100, cutOffDay: 5 });
            const replies = await many(N, () => api.move(card, { type: "EXPENSE", amountInCents: 30 }));
            assert.equal(count(replies, 201), 3);
            assert.equal(count(replies, 409), 7);
            assert.equal(await api.balance(card), 90);
            assert.equal(await api.movementCount(card), 3);
        },
    },
    {
        id: "S6",
        title: "tres borrados simultaneos del mismo movimiento dan un 204, dos 404 y revierten el saldo una vez",
        rounds: 3,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await api.debit(100);
            const movement = idOf(await api.move(account, { type: "INCOME", amountInCents: 50 }));
            const replies = await many(3, () => api.send("DELETE", h.routes.movement(account, movement)));
            assert.deepEqual(statuses(replies), [204, 404, 404]);
            assert.equal(await api.balance(account), 100);
            assert.equal(await api.movementCount(account), 1);
        },
    },
    {
        id: "S7",
        title: "ediciones simultaneas de un movimiento dejan el saldo coherente con el monto persistido",
        rounds: 3,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await api.debit(100);
            const movement = idOf(await api.move(account, { type: "INCOME", amountInCents: 10 }));
            const edit = (amountInCents: number) =>
                api.send("PUT", h.routes.movement(account, movement), {
                    type: "INCOME",
                    amountInCents,
                    description: "editado",
                    accountId: account,
                    date: new Date().toISOString(),
                });
            const puts = await Promise.all([edit(20), edit(30), edit(40)]);
            assert.deepEqual(statuses(puts), [200, 200, 200]);
            const persisted = (await api.send("GET", h.routes.movement(account, movement))).body
                .amountInCents as number;
            assert.equal(await api.balance(account), 100 + persisted);

            const mixed = await Promise.all([
                edit(50),
                ...Array.from({ length: 3 }, () => api.move(account, { type: "INCOME", amountInCents: 10 })),
            ]);
            assert.equal(count(mixed, 200) + count(mixed, 201), 4);
            const final = (await api.send("GET", h.routes.movement(account, movement))).body.amountInCents as number;
            assert.equal(await api.balance(account), 100 + final + 30);
        },
    },
    {
        id: "S8",
        title: "renombrar una cuenta mientras entran ingresos conserva el saldo de todos los aceptados",
        rounds: 5,
        run: async (h, round) => {
            const api = await accountApi(h);
            const account = await api.debit();
            const replies = await Promise.all([
                ...Array.from({ length: 3 }, () => api.move(account, { type: "INCOME", amountInCents: 100 })),
                api.send("PUT", h.routes.account(account), { name: `Renombrada ${String(round)}` }),
                api.send("PUT", h.routes.account(account), { name: `Otra ${String(round)}` }),
            ]);
            assert.equal(count(replies, 201), 3);
            assert.equal(count(replies, 200), 2);
            assert.equal(await api.balance(account), 300);
        },
    },
    {
        id: "S9",
        title: "borrar una cuenta mientras entran movimientos nunca deja movimientos huerfanos",
        rounds: 5,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await api.debit();
            const replies = await Promise.all([
                api.move(account, { type: "INCOME", amountInCents: 5 }),
                api.send("DELETE", h.routes.account(account)),
                api.move(account, { type: "INCOME", amountInCents: 5 }),
            ]);
            const removal = replies[1].status;
            const accepted = count([replies[0], replies[2]], 201);
            if (await api.accountExists(account)) {
                assert.equal(removal, 409);
                assert.equal(await api.movementCount(account), accepted);
                assert.equal(await api.balance(account), 5 * accepted);
            } else {
                assert.equal(removal, 204);
                assert.equal(accepted, 0);
                assert.equal(await api.movementCount(account), 0);
            }
        },
    },
    {
        id: "S10",
        title: "seis pagos de cuota sobre tres cuotas aplican uno por ciclo y rechazan cinco",
        rounds: 3,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await creditAccount(api);
            const purchase = await newPurchase(h, account, 3);
            const { chargeDue } = installmentUseCases(h);
            const results = await many(6, () => outcome(chargeDue.execute({ purchaseId: purchase.id })));
            assert.equal(results.filter((result) => result === "applied").length, 1);
            const stored = await h.repos.installmentPurchaseRepository.findById(purchase.id);
            assert.equal(stored?.paidInstallments, 1);
            assert.equal(await api.balance(account), 10_000);
            assert.equal(await reserved(h, account), 20_000);
            assert.equal(await generated(h, account, purchase.id), 1);
        },
    },
    {
        id: "S11",
        title: "dos adelantos de 4 y un pago sobre seis cuotas aplican dos operaciones y suman cinco cuotas",
        rounds: 5,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await creditAccount(api);
            const purchase = await newPurchase(h, account, 6);
            const { chargeDue, advance } = installmentUseCases(h);
            const results = await Promise.all([
                outcome(advance.execute({ purchaseId: purchase.id, count: 4 })),
                outcome(advance.execute({ purchaseId: purchase.id, count: 4 })),
                outcome(chargeDue.execute({ purchaseId: purchase.id })),
            ]);
            assert.equal(results.filter((result) => result === "applied").length, 2);
            const stored = await h.repos.installmentPurchaseRepository.findById(purchase.id);
            assert.equal((stored?.paidInstallments ?? 0) + (stored?.advancedInstallments ?? 0), 5);
            assert.equal(await api.balance(account), 50_000);
            assert.equal(await generated(h, account, purchase.id), 2);
        },
    },
    {
        id: "S12",
        title: "cuatro cancelaciones simultaneas de una compra dan un 200, tres 409 y un solo reembolso",
        rounds: 3,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await creditAccount(api);
            const purchase = await newPurchase(h, account, 6);
            const { chargeDue } = installmentUseCases(h);
            const { advance } = installmentUseCases(h);
            await chargeDue.execute({ purchaseId: purchase.id });
            await advance.execute({ purchaseId: purchase.id, count: 1 });
            assert.equal(await api.balance(account), 20_000);
            const replies = await many(4, () => api.send("POST", h.routes.cancelPurchase(purchase.id)));
            assert.deepEqual(statuses(replies), [200, 409, 409, 409]);
            assert.equal(await api.balance(account), 0);
            assert.equal(await reserved(h, account), 0);
            assert.equal((await h.repos.installmentPurchaseRepository.findById(purchase.id))?.isActive, false);
            assert.equal(await generated(h, account, purchase.id), 3);
        },
    },
    {
        id: "S13",
        title: "una cancelacion frente a un pago deja la compra inactiva, sin reserva y sin deuda en cualquier orden",
        rounds: 5,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await creditAccount(api);
            const purchase = await newPurchase(h, account, 6);
            const { chargeDue } = installmentUseCases(h);
            const [cancelled, paid] = await Promise.all([
                api.send("POST", h.routes.cancelPurchase(purchase.id)),
                outcome(chargeDue.execute({ purchaseId: purchase.id })),
            ]);
            assert.equal(cancelled.status, 200);
            assert.equal(await api.balance(account), 0);
            assert.equal(await reserved(h, account), 0);
            assert.equal((await h.repos.installmentPurchaseRepository.findById(purchase.id))?.isActive, false);
            assert.equal(await generated(h, account, purchase.id), paid === "applied" ? 2 : 0);
        },
    },
    {
        id: "S14",
        title: "aceptaciones simultaneas del mismo codigo crean como mucho una pertenencia",
        rounds: 3,
        run: async (h) => {
            const home = await household(h);
            const { code } = await invite(h, home);
            const rivals = [await h.addUser(), await h.addUser(), await h.addUser(), await h.addUser()];
            const replies = await Promise.all(rivals.map((actor) => accept(h, actor, code)));
            assert.deepEqual(statuses(replies), [200, 404, 404, 404]);
            assert.equal(await membersOf(h, home.group), 2);

            const again = await invite(h, home);
            const guest = await h.addUser();
            assert.deepEqual(statuses(await many(4, () => accept(h, guest, again.code))), [200, 200, 200, 200]);
            assert.equal(await membersOf(h, home.group), 3);
        },
    },
    {
        id: "S15",
        title: "dos administradores que se quitan o se degradan mutuamente dejan siempre un administrador",
        rounds: 5,
        run: async (h) => {
            const second = await h.addUser();
            const { owner, group } = await household(h, [[second, "GROUP_ADMIN"]]);
            const removals = await Promise.all([
                h.send("DELETE", `${API}/grupohogares/${group}/miembros/${second.id}`, { token: owner.token }),
                h.send("DELETE", `${API}/grupohogares/${group}/miembros/${owner.id}`, { token: second.token }),
            ]);
            assert.equal(count(removals, 204), 1);
            assert.ok(removals.every((reply) => [204, 403, 409].includes(reply.status)));
            assert.equal(await adminCount(h, group), 1);

            const third = await h.addUser();
            const pair = await household(h, [[third, "GROUP_ADMIN"]]);
            const demotions = await Promise.all([
                h.send("PATCH", `${API}/grupohogares/${pair.group}/miembros/${third.id}`, {
                    token: pair.owner.token,
                    body: { role: "MEMBER" },
                }),
                h.send("PATCH", `${API}/grupohogares/${pair.group}/miembros/${pair.owner.id}`, {
                    token: third.token,
                    body: { role: "MEMBER" },
                }),
            ]);
            assert.equal(count(demotions, 200), 1);
            assert.ok(demotions.every((reply) => [200, 403, 409].includes(reply.status)));
            assert.equal(await adminCount(h, pair.group), 1);
        },
    },
    {
        id: "S16",
        title: "borrar un hogar mientras entran gastos, liquidaciones y miembros nunca deja hijos activos",
        rounds: 5,
        run: async (h) => {
            const payer = await h.addUser();
            const debtor = await h.addUser();
            const newcomer = await h.addUser();
            const home = await household(h, [
                [payer, "MEMBER"],
                [debtor, "MEMBER"],
            ]);
            const { owner, group } = home;
            const { code } = await invite(h, home);
            const category = await categoryId(h);
            const replies = await Promise.all([
                h.send("DELETE", `${API}/grupohogares/${group}`, { token: owner.token }),
                h.send("POST", `${API}/gastos`, {
                    token: owner.token,
                    body: expenseBody(group, category, [[owner, 100]]),
                }),
                h.send("POST", `${API}/liquidaciones`, {
                    token: owner.token,
                    body: { groupId: group, fromUserId: debtor.id, toUserId: payer.id, amountInCents: 100 },
                }),
                accept(h, newcomer, code),
            ]);
            assert.ok([200, 404].includes(replies[3].status), String(replies[3].status));
            const alive = (await h.repos.groupRepository.findById(group)) !== null;
            const expenses = (await h.repos.expenseRepository.search({ groupId: group, page: 1, limit: 5 })).total;
            const settlements = (await h.repos.settlementRepository.search({ groupId: group, page: 1, limit: 5 }))
                .total;
            if (alive) {
                assert.equal(replies[0].status, 409);
                assert.equal(expenses, count([replies[1]], 201));
                assert.equal(settlements, count([replies[2]], 201));
            } else {
                assert.equal(replies[0].status, 204);
                assert.equal(expenses, 0);
                assert.equal(settlements, 0);
            }
        },
    },
    {
        id: "S17",
        title: "transiciones, ediciones y borrados simultaneos de una liquidacion aplican una sola vez",
        rounds: 5,
        run: async (h) => {
            const from = await h.addUser();
            const to = await h.addUser();
            const { owner, group } = await household(h, [
                [from, "MEMBER"],
                [to, "MEMBER"],
            ]);
            const create = async (): Promise<string> => {
                const reply = await h.send("POST", `${API}/liquidaciones`, {
                    token: owner.token,
                    body: { groupId: group, fromUserId: from.id, toUserId: to.id, amountInCents: 100 },
                });
                assert.equal(reply.status, 201);
                return idOf(reply);
            };

            const transitioned = await create();
            const transitions = await many(6, () =>
                h.send("PATCH", `${API}/liquidaciones/${transitioned}/notificada`, { token: owner.token, body: {} }),
            );
            assert.deepEqual(statuses(transitions), [200, 409, 409, 409, 409, 409]);
            const history = await h.repos.settlementHistoryRepository.findBySettlement(transitioned);
            assert.equal(history.length, 2);

            const edited = await create();
            const [edit, move] = await Promise.all([
                h.send("PATCH", `${API}/liquidaciones/${edited}`, { token: owner.token, body: { notes: "nota" } }),
                h.send("PATCH", `${API}/liquidaciones/${edited}/notificada`, { token: owner.token, body: {} }),
            ]);
            assert.equal(move.status, 200);
            const stored = await h.repos.settlementRepository.findById(edited);
            assert.equal(stored?.status, "NOTIFIED");
            assert.ok([200, 409].includes(edit.status));

            const removed = await create();
            const deletions = await many(3, () =>
                h.send("DELETE", `${API}/liquidaciones/${removed}`, { token: owner.token }),
            );
            assert.deepEqual(statuses(deletions), [204, 404, 404]);
        },
    },
    {
        id: "S18",
        title: "las claves unicas dejan un solo ganador y un 409 al resto",
        rounds: 2,
        run: async (h) => {
            const admin = await h.addUser(UserRole.SYSTEM_ADMIN);
            const email = `unico-${randomUUID().slice(0, 8)}@example.test`;

            const registered = await many(8, () =>
                h.send("POST", `${API}/auth/register`, { body: { email, password: PASSWORD, name: "Uno" } }),
            );
            assert.deepEqual(statuses(registered), [201, 409, 409, 409, 409, 409, 409, 409]);
            assertOpaqueConflicts(registered);

            const created = await many(4, () =>
                h.send("POST", `${API}/usuarios`, {
                    token: admin.token,
                    body: { email: `a-${email}`, password: PASSWORD, name: "Dos" },
                }),
            );
            assert.deepEqual(statuses(created), [201, 409, 409, 409]);
            assertOpaqueConflicts(created);

            const left = await h.addUser();
            const right = await h.addUser();
            const shared = `b-${email}`;
            const patches = await Promise.all(
                [left, right].map((user) =>
                    h.send("PATCH", `${API}/usuarios/${user.id}`, {
                        token: user.token,
                        body: { email: shared, currentPassword: PASSWORD },
                    }),
                ),
            );
            assert.deepEqual(statuses(patches), [200, 409]);

            const { owner, group } = await household(h);
            const name = `Categoria ${email}`.slice(0, 40);
            const categories = await many(6, () =>
                h.send("POST", `${API}/grupos/${group}/categorias`, { token: owner.token, body: { name } }),
            );
            assert.deepEqual(statuses(categories), [201, 409, 409, 409, 409, 409]);
            assertOpaqueConflicts(categories);

            const category = await categoryId(h);
            const budget = () =>
                h.send("POST", `${API}/presupuestos`, {
                    token: owner.token,
                    body: {
                        groupId: group,
                        categoryId: category,
                        limitAmountInCents: 1000,
                        periodStart: "2026-12-01T06:00:00.000Z",
                        periodEnd: "2027-01-01T06:00:00.000Z",
                    },
                });
            assert.deepEqual(statuses(await many(6, budget)), [201, 409, 409, 409, 409, 409]);

            const guest = await h.addUser();
            const other = await h.addUser();
            for (const user of [guest, other]) {
                await h.repos.groupMembershipRepository.insert(
                    new GroupMembership({ groupId: group, userId: user.id, role: GroupRole.MEMBER }),
                );
            }
            const expense = await h.send("POST", `${API}/gastos`, {
                token: owner.token,
                body: expenseBody(group, category, [
                    [owner, 500],
                    [other, 500],
                ]),
            });
            assert.equal(expense.status, 201);
            const [vacated] = (await h.repos.expenseParticipationRepository.findByExpense(idOf(expense))).filter(
                (share) => share.userId === other.id,
            );
            const removed = await h.send("DELETE", `${API}/participaciongastos/${vacated.id}`, {
                token: owner.token,
            });
            assert.equal(removed.status, 204);
            const shares = await many(5, () =>
                h.send("POST", `${API}/participaciongastos`, {
                    token: owner.token,
                    body: { expenseId: idOf(expense), userId: guest.id, amountInCents: 100 },
                }),
            );
            assert.deepEqual(statuses(shares), [201, 409, 409, 409, 409]);
        },
    },
    {
        id: "S19",
        title: "gastos y pagos simultaneos del mismo hogar suman exacto en los saldos cruzados",
        rounds: 2,
        run: async (h) => {
            const debtor = await h.addUser();
            const { owner, group } = await household(h, [[debtor, "MEMBER"]]);
            const category = await categoryId(h);
            const spend = () =>
                h.send("POST", `${API}/gastos`, {
                    token: owner.token,
                    body: expenseBody(group, category, [
                        [owner, 50],
                        [debtor, 50],
                    ]),
                });
            const spent = await many(6, spend);
            assert.equal(count(spent, 201), 6);
            const balance = async (): Promise<number[]> =>
                (
                    (await h.send("GET", `${API}/grupos/${group}/balance`, { token: owner.token })).body.data as Body[]
                ).map((entry) => entry.amountInCents as number);
            assert.deepEqual(await balance(), [300]);

            const pay = (amountInCents: number) =>
                h.send("POST", `${API}/liquidaciones/saldar`, {
                    token: debtor.token,
                    body: { groupId: group, fromUserId: debtor.id, toUserId: owner.id, amountInCents },
                });
            // Cinco pagos de 100 y un gasto de 50 que entra en cualquier punto: caben tres pagos sea cual sea el orden.
            const paid = await Promise.all([...Array.from({ length: 5 }, () => pay(100)), spend()]);
            assert.equal(count(paid, 201), 4);
            assert.equal(count(paid, 409), 2);
            assert.deepEqual(await balance(), [50]);
            const rest = await many(4, () => pay(50));
            assert.equal(count(rest, 201), 1);
            assert.equal(count(rest, 409), 3);
            assert.deepEqual(await balance(), []);
        },
    },
    {
        id: "S20",
        title: "doce altas de gasto por /gastos y /gastos/repartir reparten los folios 1 a 12 sin huecos ni repetidos",
        rounds: 3,
        run: async (h) => {
            const { owner, group } = await household(h);
            const category = await categoryId(h);
            const replies = await many(12, (index) => createViaPath(h, owner, group, category, index));
            assert.equal(count(replies, 201), 12, JSON.stringify(statuses(replies)));
            assert.deepEqual(foliosOf(replies), range(1, 12));
            assert.deepEqual(await storedFolios(h, group), range(1, 12));
        },
    },
    {
        id: "S21",
        title: "borrar el ultimo gasto mientras entran seis altas no reutiliza su folio",
        rounds: 3,
        run: async (h) => {
            const { owner, group } = await household(h);
            const category = await categoryId(h);
            const first = await many(3, (index) => createViaPath(h, owner, group, category, index));
            assert.equal(count(first, 201), 3);
            const last = first.find((reply) => reply.body.folio === "GAS-000003");
            assert.ok(last, "falta el folio 3");
            const replies = await Promise.all([
                h.send("DELETE", `${API}/gastos/${idOf(last)}`, { token: owner.token }),
                ...Array.from({ length: 6 }, (_, index) => createViaPath(h, owner, group, category, index)),
            ]);
            assert.equal(replies[0].status, 204);
            const created = replies.slice(1);
            assert.equal(count(created, 201), 6, JSON.stringify(statuses(created)));
            assert.deepEqual(foliosOf(created), range(4, 9));
            assert.deepEqual(await storedFolios(h, group), [1, 2, ...range(4, 9)]);
        },
    },
    {
        id: "S22",
        title: "dos hogares que reciben altas a la vez llevan cada uno su propia serie de folios desde 1",
        rounds: 3,
        run: async (h) => {
            const first = await household(h);
            const second = await household(h);
            const category = await categoryId(h);
            const replies = await Promise.all(
                Array.from({ length: 12 }, (_, index) => {
                    const home = index % 2 === 0 ? first : second;
                    return createViaPath(h, home.owner, home.group, category, index);
                }),
            );
            assert.equal(count(replies, 201), 12, JSON.stringify(statuses(replies)));
            assert.deepEqual(await storedFolios(h, first.group), range(1, 6));
            assert.deepEqual(await storedFolios(h, second.group), range(1, 6));
        },
    },
    {
        id: "S23",
        title: "una rafaga de un atacante autenticado sobre cuentas y compras ajenas solo recibe 404 y no cambia nada mientras la victima opera",
        rounds: 3,
        run: async (h) => {
            const victim = await accountApi(h);
            const account = await victim.debit();
            const card = await creditAccount(victim);
            const purchase = await newPurchase(h, card, 6);
            const movement = idOf(await victim.move(account, { type: "INCOME", amountInCents: 10 }));
            const attacker = await h.addUser();
            const hit = (method: string, path: string, body?: unknown) =>
                h.send(method, path, { token: attacker.token, body });
            const edit = {
                type: "INCOME",
                amountInCents: 999,
                accountId: account,
                description: "x",
                date: "2026-11-05T10:00:00.000Z",
            };
            const attacks = Array.from({ length: 4 }, () => [
                hit("GET", h.routes.account(account)),
                hit("PUT", h.routes.account(account), { name: "Robada" }),
                hit("DELETE", h.routes.account(account)),
                hit("GET", h.routes.movements(account)),
                hit("POST", h.routes.movements(account), { type: "EXPENSE", amountInCents: 5, description: "x" }),
                hit("GET", h.routes.movement(account, movement)),
                hit("PUT", h.routes.movement(account, movement), edit),
                hit("DELETE", h.routes.movement(account, movement)),
                hit("POST", h.routes.cancelPurchase(purchase.id), {}),
            ]).flat();
            const legitimate = many(9, () => victim.move(account, { type: "INCOME", amountInCents: 10 }));
            const [denied, own] = await Promise.all([Promise.all(attacks), legitimate]);
            assert.deepEqual([...new Set(statuses(denied))], [404]);
            assert.equal(count(own, 201), 9);
            assert.equal(await victim.balance(account), 100);
            assert.equal(await victim.movementCount(account), 10);
            assert.equal((await h.repos.accountRepository.findById(account))?.name, "Cuenta");
            assert.equal((await h.repos.installmentPurchaseRepository.findById(purchase.id))?.isActive, true);
        },
    },
    {
        id: "S28",
        title: "el alta de una compra y el borrado de la misma tarjeta nunca producen 5xx: gana el borrado o gana el alta",
        rounds: 5,
        run: async (h) => {
            const api = await accountApi(h);
            const card = await creditAccount(api);
            const [created, removed] = await Promise.all([
                api.send("POST", `${API}/compras-plazos`, {
                    accountId: card,
                    description: "Laptop",
                    totalAmountInCents: 6_000,
                    totalInstallments: 6,
                    monthlyPaymentInCents: 1_000,
                }),
                api.send("DELETE", h.routes.account(card)),
            ]);
            const purchases = await h.repos.installmentPurchaseRepository.findByAccount(card);
            if (created.status === 201) {
                assert.equal(removed.status, 409);
                assert.equal(purchases.length, 1);
                assert.equal(await h.repos.accountRepository.findById(card).then((found) => found !== null), true);
            } else {
                assert.equal(created.status, 422);
                assert.ok(removed.status >= 200 && removed.status < 300, `borrado: ${String(removed.status)}`);
                assert.equal(purchases.length, 0);
                assert.equal(await h.repos.accountRepository.findById(card), null);
            }
        },
    },
    {
        id: "S29",
        title: "altas HTTP simultaneas con credito para una sola dan un 201 y el resto 409 sin exceder el limite",
        rounds: 3,
        run: async (h) => {
            const api = await accountApi(h);
            const card = await api.create({
                name: "Tarjeta",
                type: "CREDIT",
                creditLimitInCents: 100_000,
                cutOffDay: 5,
            });
            const replies = await many(4, () =>
                api.send("POST", `${API}/compras-plazos`, {
                    accountId: card,
                    description: "Laptop",
                    totalAmountInCents: 60_000,
                    totalInstallments: 6,
                    monthlyPaymentInCents: 10_000,
                }),
            );
            assert.equal(count(replies, 201), 1, JSON.stringify(statuses(replies)));
            assert.equal(count(replies, 409), 3);
            assert.equal((await h.repos.installmentPurchaseRepository.findByAccount(card)).length, 1);
            // La primera mensualidad se carga dentro del alta: deja de estar reservada y pasa a saldo.
            assert.equal(await reserved(h, card), 50_000);
            assert.equal(await api.balance(card), 10_000);
        },
    },
    {
        id: "S30",
        title: "el cargo automatico frente a pagar, adelantar, cancelar y un gasto manual conserva la identidad reserva = deuda y un solo cargo por mensualidad",
        rounds: 5,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await creditAccount(api);
            const purchase = await newPurchase(h, account, 6, 40);
            const { chargeDue, advance, charge } = installmentUseCases(h);
            const later = new Date(Date.now() + 5 * 86_400_000);
            const results = await Promise.all([
                outcome(charge.execute({ purchaseId: purchase.id, installmentNumber: 1, now: later })),
                outcome(charge.execute({ purchaseId: purchase.id, installmentNumber: 1, now: later })),
                outcome(chargeDue.execute({ purchaseId: purchase.id })),
                outcome(advance.execute({ purchaseId: purchase.id, count: 1 })),
                api.move(account, { type: "EXPENSE", amountInCents: 100 }),
            ]);
            assert.equal(results[4].status, 201);
            const stored = await h.repos.installmentPurchaseRepository.findById(purchase.id);
            assert.ok(stored);
            const numbers = (await h.repos.movementRepository.findByAccount(account))
                .filter((movement) => movement.installmentNumber !== null)
                .map((movement) => movement.installmentNumber);
            assert.equal(new Set(numbers).size, numbers.length, `numeros repetidos: ${numbers.join(",")}`);
            assert.equal(await reserved(h, account), stored.remainingDebt.amountInCents);
            assert.equal(stored.paidInstallments, numbers.length);

            const cancel = await api.send("POST", h.routes.cancelPurchase(purchase.id));
            assert.ok([200, 409].includes(cancel.status));
            assert.equal(await reserved(h, account), 0);
        },
    },
    {
        id: "S32",
        title: "adelantos por monto simultaneos nunca superan el maximo adelantable y, frente a cargo, pagar, adelantar por count, cancelar y gasto manual, conservan reserva = deuda y cargado + deuda = total",
        rounds: 5,
        run: async (h) => {
            const api = await accountApi(h);
            const { chargeDue, advance, charge } = installmentUseCases(h);

            const only = await creditAccount(api);
            const capped = await newPurchase(h, only, 6, 40);
            const prepaid = await Promise.all(
                Array.from({ length: 5 }, () =>
                    outcome(advance.execute({ purchaseId: capped.id, amountInCents: 25_000 })),
                ),
            );
            assert.equal(prepaid.filter((result) => result === "applied").length, 2, prepaid.join(","));
            const afterCap = await h.repos.installmentPurchaseRepository.findById(capped.id);
            assert.ok(afterCap);
            assert.deepEqual(
                [afterCap.remainingInstallments, afterCap.partialPaidInCents, afterCap.isActive],
                [1, 0, true],
            );
            assert.equal(await reserved(h, only), afterCap.remainingDebt.amountInCents);

            const account = await creditAccount(api);
            const purchase = await newPurchase(h, account, 6, 40);
            const later = new Date(Date.now() + 5 * 86_400_000);
            const results = await Promise.all([
                outcome(advance.execute({ purchaseId: purchase.id, amountInCents: 15_000 })),
                outcome(advance.execute({ purchaseId: purchase.id, amountInCents: 15_000 })),
                outcome(charge.execute({ purchaseId: purchase.id, installmentNumber: 1, now: later })),
                outcome(chargeDue.execute({ purchaseId: purchase.id })),
                outcome(advance.execute({ purchaseId: purchase.id, count: 1 })),
                api.move(account, { type: "EXPENSE", amountInCents: 100 }),
            ]);
            assert.equal(results[5].status, 201);
            const stored = await h.repos.installmentPurchaseRepository.findById(purchase.id);
            assert.ok(stored);
            assert.ok(stored.partialPaidInCents >= 0 && stored.partialPaidInCents < 10_000);
            assert.equal(await reserved(h, account), stored.remainingDebt.amountInCents);
            const chargedInCents = (await h.repos.movementRepository.findByAccount(account))
                .filter((movement) => movement.installmentPurchaseId === purchase.id)
                .reduce((sum, movement) => sum + movement.amount.amountInCents, 0);
            assert.equal(chargedInCents + stored.remainingDebt.amountInCents, 60_000);

            const cancel = await api.send("POST", h.routes.cancelPurchase(purchase.id));
            assert.ok([200, 409].includes(cancel.status));
            assert.equal(await reserved(h, account), 0);
        },
    },
    {
        id: "S31",
        title: "inicializar el calendario de una compra heredada frente a pagar no pisa la mensualidad pagada",
        rounds: 5,
        run: async (h) => {
            const api = await accountApi(h);
            const account = await creditAccount(api);
            const legacy = InstallmentPurchase.create({
                id: randomUUID(),
                accountId: account,
                description: "Previa",
                totalAmountInCents: 60_000,
                totalInstallments: 6,
                monthlyPaymentInCents: 10_000,
            });
            const card = await h.repos.accountRepository.findById(account);
            assert.ok(card);
            card.reserveCredit(legacy.remainingDebt);
            await h.repos.accountRepository.save(card);
            await h.repos.installmentPurchaseRepository.save(legacy);
            const scheduler = new ScheduleInstallmentCharges(
                h.repos.installmentPurchaseRepository,
                h.repos.accountRepository,
                new InMemoryJobQueue({
                    policy: { maxAttempts: 1, baseMs: 1, maxMs: 1 },
                    maxPayloadBytes: 65_536,
                }),
                { batch: 50, enqueueTimeoutMs: 200 },
                undefined,
                h.repos.unitOfWork,
            );
            const { chargeDue } = installmentUseCases(h);
            await Promise.all([
                scheduler.execute({ now: new Date() }),
                outcome(chargeDue.execute({ purchaseId: legacy.id })),
            ]);
            const stored = await h.repos.installmentPurchaseRepository.findById(legacy.id);
            assert.ok(stored);
            const numbers = (await h.repos.movementRepository.findByAccount(account))
                .filter((movement) => movement.installmentNumber !== null)
                .map((movement) => movement.installmentNumber);
            assert.equal(stored.paidInstallments, numbers.length);
            assert.notEqual(stored.nextChargeDate, null);
            assert.equal(await reserved(h, account), stored.remainingDebt.amountInCents);
        },
    },
    {
        id: "S33",
        title: "pagos a tarjeta simultaneos nunca superan la deuda ni dejan saldo negativo y, frente a gasto, transferencia ordinaria, pago cruzado y borrado, conservan el dinero",
        rounds: 5,
        run: async (h) => {
            const api = await accountApi(h);
            const pays = (cardId: string, sourceAccountId: string, amountInCents: number) =>
                api.send("POST", `${API}/cuentas/${cardId}/pagos`, { sourceAccountId, amountInCents });

            const card = await creditAccount(api);
            assert.equal((await api.move(card, { type: "EXPENSE", amountInCents: 10_000 })).status, 201);
            const source = await api.debit(100_000);
            const burst = await many(5, () => pays(card, source, 4_000));
            assert.deepEqual(statuses(burst), [201, 201, 409, 409, 409]);
            assert.equal(await api.balance(card), 2_000);
            assert.equal(await api.balance(source), 92_000);
            assert.equal(
                (await h.repos.movementRepository.searchIncomingTransfers(card, { page: 1, limit: 10 })).total,
                2,
            );

            const first = await creditAccount(api);
            const second = await creditAccount(api);
            for (const id of [first, second]) {
                assert.equal((await api.move(id, { type: "EXPENSE", amountInCents: 5_000 })).status, 201);
            }
            const origin = await api.debit(100_000);
            const crossed = await Promise.all([
                ...Array.from({ length: 3 }, () => pays(first, origin, 1_000)),
                ...Array.from({ length: 3 }, () => pays(second, origin, 1_000)),
                api.move(first, { type: "EXPENSE", amountInCents: 500 }),
                api.move(origin, {
                    type: "TRANSFER",
                    amountInCents: 700,
                    destinationAccountId: second,
                }),
            ]);
            assert.deepEqual(statuses(crossed.slice(0, 6)), [201, 201, 201, 201, 201, 201]);
            assert.deepEqual(statuses(crossed.slice(6)), [201, 201]);
            assert.equal(await api.balance(first), 5_000 + 500 - 3_000);
            assert.equal(await api.balance(second), 5_000 - 3_000 - 700);
            assert.equal(await api.balance(origin), 100_000 - 6_000 - 700);

            const doomed = await creditAccount(api);
            assert.equal((await api.move(doomed, { type: "EXPENSE", amountInCents: 3_000 })).status, 201);
            const funds = await api.debit(10_000);
            const [paid, removed] = await Promise.all([
                pays(doomed, funds, 1_000),
                api.send("DELETE", h.routes.account(doomed)),
            ]);
            assert.ok([201, 404, 409].includes(paid.status), String(paid.status));
            assert.ok([204, 409].includes(removed.status), String(removed.status));
            const remaining = await api.balance(funds);
            assert.equal(remaining, paid.status === 201 ? 9_000 : 10_000);
            if (removed.status === 204) assert.equal(await api.accountExists(doomed), false);
        },
    },
    {
        id: "S34",
        title: "confirmaciones simultaneas de pagos recurrentes cobran una sola vez cada ocurrencia, nunca dejan saldo negativo y, frente a la baja del pago, conservan el dinero",
        rounds: 3,
        run: async (h) => {
            const api = await accountApi(h);
            const RECURRING = `${API}/pagos-recurrentes`;
            // Todas las ocurrencias de 2026 son anteriores o iguales a la proxima, sea cual sea la fecha de la corrida.
            const monthly = async (accountId: string) => {
                const reply = await api.send("POST", RECURRING, {
                    name: "Internet",
                    amountInCents: 1_000,
                    frequency: "MONTHLY",
                    payDay: 12,
                    startDate: "2026-01-01",
                    accountId,
                });
                assert.equal(reply.status, 201);
                return idOf(reply);
            };
            const confirm = (paymentId: string, occurrenceDate: string) =>
                api.send("POST", `${RECURRING}/${paymentId}/confirmaciones`, { occurrenceDate });

            const funds = await api.debit(100_000);
            const payment = await monthly(funds);
            const burst = await many(5, () => confirm(payment, "2026-01-12"));
            assert.deepEqual(statuses(burst), [201, 409, 409, 409, 409]);
            assert.equal(await api.balance(funds), 99_000);
            assert.equal(await api.movementCount(funds), 2);

            const short = await api.debit(2_500);
            const limited = await monthly(short);
            const months = ["2026-01-12", "2026-02-12", "2026-03-12", "2026-04-12"];
            const spread = await Promise.all(months.map((date) => confirm(limited, date)));
            assert.deepEqual(statuses(spread), [201, 201, 409, 409]);
            assert.equal(await api.balance(short), 500);

            const doomed = await api.debit(10_000);
            const gone = await monthly(doomed);
            const [confirmed, removed] = await Promise.all([
                confirm(gone, "2026-01-12"),
                api.send("DELETE", `${RECURRING}/${gone}`),
            ]);
            assert.ok([201, 404].includes(confirmed.status), String(confirmed.status));
            assert.equal(removed.status, 204);
            assert.equal(await api.balance(doomed), confirmed.status === 201 ? 9_000 : 10_000);
            assert.equal((await api.send("GET", `${RECURRING}/${gone}`)).status, 404);
        },
    },
    {
        id: "S35",
        title: "renovaciones simultaneas con el mismo refresh token rotan una sola vez (el resto 409) y, frente a su revocacion, ningun token sobrevive",
        rounds: 3,
        run: async (h) => {
            const REFRESH = `${API}/auth/refresh-token`;
            const unique = randomUUID().slice(0, 8);
            const open = async () => {
                const reply = await h.send("POST", `${API}/auth/register`, {
                    body: {
                        email: `sesion-${unique}-${randomUUID().slice(0, 6)}@example.test`,
                        password: PASSWORD,
                        name: "Uno",
                    },
                });
                assert.equal(reply.status, 201);
                return reply.body.refreshToken as string;
            };
            const renew = (refreshToken: string) => h.send("POST", REFRESH, { body: { refreshToken } });

            const first = await open();
            const burst = await many(6, () => renew(first));
            assert.deepEqual(statuses(burst), [200, 409, 409, 409, 409, 409]);
            const winner = burst.find((reply) => reply.status === 200);
            assert.ok(winner);
            const next = winner.body.refreshToken as string;
            assert.notEqual(next, first);
            assert.equal((await renew(next)).status, 200);

            const contested = await open();
            const [renewed, revoked] = await Promise.all([
                renew(contested),
                h.send("POST", `${REFRESH}/revoke`, { body: { refreshToken: contested } }),
            ]);
            assert.equal(revoked.status, 204);
            assert.ok([200, 401].includes(renewed.status), String(renewed.status));
            assert.equal((await renew(contested)).status, 401);
            if (renewed.status === 200) assert.equal((await renew(renewed.body.refreshToken as string)).status, 401);
        },
    },
    {
        id: "S36",
        title: "pasar a Lector al otro administrador mientras uno sale, se degrada o borra su cuenta deja siempre un administrador efectivo",
        rounds: 5,
        run: async (h) => {
            const root = await h.addUser(UserRole.SYSTEM_ADMIN);
            const departures: ((group: string, owner: RaceActor) => Promise<Reply>)[] = [
                (group, owner) =>
                    h.send("DELETE", `${API}/grupohogares/${group}/miembros/${owner.id}`, { token: owner.token }),
                (group, owner) =>
                    h.send("PATCH", `${API}/grupohogares/${group}/miembros/${owner.id}`, {
                        token: owner.token,
                        body: { role: "MEMBER" },
                    }),
                (_, owner) => h.send("DELETE", `${API}/usuarios/${owner.id}`, { token: root.token }),
            ];
            for (const depart of departures) {
                const second = await h.addUser();
                const { owner, group } = await household(h, [[second, "GROUP_ADMIN"]]);
                const [demoted, departed] = await Promise.all([
                    h.send("PATCH", `${API}/usuarios/${second.id}/rol`, {
                        token: root.token,
                        body: { role: "READER" },
                    }),
                    depart(group, owner),
                ]);
                const outcome = [demoted.status, departed.status];
                assert.equal(outcome.filter((status) => status === 409).length, 1, outcome.join());
                assert.ok(
                    outcome.every((status) => [200, 204, 409].includes(status)),
                    outcome.join(),
                );
                const effective = await effectiveHouseholdAdminIds(
                    { memberships: h.repos.groupMembershipRepository, users: h.repos.userRepository },
                    group,
                );
                assert.equal(effective.length, 1, outcome.join());
            }
        },
    },
    {
        id: "S37",
        title: "aceptar y revocar a la vez dejan o la pertenencia o la invitacion revocada",
        rounds: 5,
        run: async (h) => {
            const home = await household(h);
            const invitation = await invite(h, home);
            const guest = await h.addUser();
            const [accepted, revoked] = await Promise.all([
                accept(h, guest, invitation.code),
                h.send("DELETE", `${API}/grupohogares/${home.group}/invitaciones/${invitation.id}`, {
                    token: home.owner.token,
                }),
            ]);
            assert.equal(revoked.status, 204);
            assert.ok([200, 404].includes(accepted.status), String(accepted.status));
            assert.equal(await membersOf(h, home.group), accepted.status === 200 ? 2 : 1);
        },
    },
    {
        id: "S38",
        title: "el ultimo hueco de un hogar lo ocupa una sola de las aceptaciones",
        rounds: 2,
        run: async (h) => {
            const home = await household(h);
            for (let index = 0; index < 18; index += 1) {
                const filler = await h.addUser();
                await h.repos.groupMembershipRepository.insert(
                    new GroupMembership({ groupId: home.group, userId: filler.id, role: GroupRole.MEMBER }),
                );
            }
            const invited = await many(4, async () => ({ actor: await h.addUser(), ...(await invite(h, home)) }));
            const replies = await Promise.all(invited.map(({ actor, code }) => accept(h, actor, code)));
            assert.deepEqual(statuses(replies), [200, 409, 409, 409]);
            assert.equal(await membersOf(h, home.group), 20);
        },
    },
    {
        id: "S39",
        title: "quien tiene nueve hogares entra solo en uno al aceptar varias invitaciones a la vez",
        rounds: 2,
        run: async (h) => {
            const guest = await h.addUser();
            for (let index = 0; index < 9; index += 1) {
                const created = await h.send("POST", `${API}/grupohogares`, {
                    token: guest.token,
                    body: { name: "Propio" },
                });
                assert.equal(created.status, 201);
            }
            const codes: string[] = [];
            for (let index = 0; index < 4; index += 1) codes.push((await invite(h, await household(h))).code);
            const replies = await Promise.all(codes.map((code) => accept(h, guest, code)));
            assert.deepEqual(statuses(replies), [200, 409, 409, 409]);
            assert.equal((await h.repos.groupRepository.findByUser(guest.id)).length, 10);
        },
    },
    {
        id: "S40",
        title: "crear a la vez con nueve invitaciones vigentes deja pasar solo la decima",
        rounds: 3,
        run: async (h) => {
            const home = await household(h);
            for (let index = 0; index < 9; index += 1) await invite(h, home);
            const replies = await many(8, () =>
                h.send("POST", `${API}/grupohogares/${home.group}/invitaciones`, { token: home.owner.token, body: {} }),
            );
            assert.deepEqual(statuses(replies), [201, 409, 409, 409, 409, 409, 409, 409]);
            for (const reply of replies.filter((entry) => entry.status === 409)) {
                assert.equal((reply.body.error as Body).code, "limit_reached");
            }
            const pending = await h.repos.householdInvitationRepository.findPendingByGroup(home.group, new Date());
            assert.equal(pending.length, 10);
        },
    },
];

export const CONTROL_SCENARIOS = ["S1", "S6", "S8", "S20"] as const;

function scenarioById(id: string): Scenario {
    const scenario = SCENARIOS.find((candidate) => candidate.id === id);
    if (!scenario) throw new Error(`unknown scenario ${id}`);
    return scenario;
}

function watchServerErrors(harness: RaceHarness, errors: string[]): RaceHarness {
    return {
        ...harness,
        send: async (method, path, options) => {
            const reply = await harness.send(method, path, options);
            if (reply.status >= 500)
                errors.push(`${method} ${path} -> ${String(reply.status)} ${JSON.stringify(reply.body)}`);
            return reply;
        },
    };
}

export function defineRaceScenarios(label: string, factory: RaceBackendFactory): void {
    void describe(`${label}: carreras`, () => {
        let backend: RaceBackend;
        before(async () => {
            backend = await factory({ degradeLocks: false });
        });
        after(async () => {
            await backend.close();
        });

        for (const scenario of SCENARIOS) {
            void test(`${scenario.id} ${scenario.title}`, async () => {
                const errors: string[] = [];
                const started = process.hrtime.bigint();
                for (let round = 0; round < scenario.rounds; round++) {
                    await scenario.run(watchServerErrors(backend.harness, errors), round);
                }
                assert.deepEqual(errors, [], "ninguna rafaga produce un 5xx");
                console.log(
                    `${label} ${scenario.id}: ${String(scenario.rounds)} ronda(s) en ${String(Number((process.hrtime.bigint() - started) / 1_000_000n))} ms`,
                );
            });
        }
    });
}

const CONTROL_ATTEMPTS = 8;

export function defineRaceControls(label: string, factory: RaceBackendFactory): void {
    void describe(`${label}: controles`, () => {
        let degraded: RaceBackend;
        before(async () => {
            degraded = await factory({ degradeLocks: true });
        });
        after(async () => {
            await degraded.close();
        });

        for (const id of CONTROL_SCENARIOS) {
            const scenario = scenarioById(id);
            void test(`control ${id}: sin bloqueos la rafaga detecta la carrera`, async () => {
                let detected = false;
                for (let attempt = 0; attempt < CONTROL_ATTEMPTS && !detected; attempt++) {
                    try {
                        await scenario.run(degraded.harness, attempt);
                    } catch (error) {
                        if (error instanceof assert.AssertionError) detected = true;
                        else throw error;
                    }
                }
                assert.ok(detected, `${id} no detecto la carrera con los bloqueos degradados`);
            });
        }
    });
}
