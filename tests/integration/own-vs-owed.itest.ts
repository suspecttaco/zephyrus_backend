import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { User } from "../../src/domain/entities/user.js";
import { BASE_EXPENSE_CATEGORIES } from "../../src/domain/expense-category-catalog.js";
import { AccountType, GroupRole, MovementType, UserRole } from "../../src/domain/enums.js";
import { Account } from "../../src/domain/entities/account.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { PurchaseCycle } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import type { Actor, Body, EntitiesApp } from "../support/entities-support.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { CYCLE_NOW } from "../support/statement-cycle-world.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const clock = fakeClock();
const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });

let dataSource: DataSource;
let running: RunningApp;
let repos: ReturnType<typeof createPostgresRepositories>;

before(async () => {
    dataSource = await openTestDataSource();
    await resetTables(dataSource);
    repos = createPostgresRepositories(dataSource);
    for (const category of BASE_EXPENSE_CATEGORIES)
        await repos.expenseCategoryRepository.save(ExpenseCategory.create(category));
    running = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            ...dormantProjection(repos),
            requestLogging: false,
            now: () => CYCLE_NOW,
            auth: {
                userRepository: repos.userRepository,
                passwordHasher: fastPasswordHasher(),
                tokenService,
                now: clock.now,
            },
        }),
    );
});

after(async () => {
    await running.close();
    await dataSource.destroy();
});

function postgresApp(): EntitiesApp {
    const actor = async (role: UserRole = UserRole.MEMBER): Promise<Actor> => {
        const user = User.create({
            id: randomUUID(),
            email: `u-${randomUUID().slice(0, 12)}@example.test`,
            passwordHash: "not-a-real-hash",
            name: "Persona",
            role,
        });
        await repos.userRepository.save(user);
        return { user, token: (await tokenService.sign(user.id)).accessToken };
    };
    const call: EntitiesApp["call"] = async (method, path, who, body, headers) => {
        const response = await fetch(`${running.baseURL}${path}`, {
            method,
            headers: {
                ...headers,
                ...(who ? { authorization: `Bearer ${who.token}` } : {}),
                ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        const isJson = (response.headers.get("content-type") ?? "").includes("json");
        return {
            status: response.status,
            headers: response.headers,
            body: text && isJson ? (JSON.parse(text) as Body) : {},
        };
    };
    const used: Pick<EntitiesApp, "actor" | "call" | "close" | "firstCategoryId" | "seedGroup"> = {
        actor,
        call,
        close: () => Promise.resolve(),
        firstCategoryId: () => Promise.resolve(BASE_EXPENSE_CATEGORIES[0].id),
        seedGroup: async (owner, members = []) => {
            const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: owner.id });
            await repos.groupRepository.save(group);
            await repos.groupMembershipRepository.save(
                new GroupMembership({ groupId: group.id, userId: owner.id, role: GroupRole.GROUP_ADMIN }),
            );
            for (const [user, role] of members) {
                await repos.groupMembershipRepository.save(
                    new GroupMembership({ groupId: group.id, userId: user.id, role }),
                );
            }
            return group;
        },
    };
    return used as EntitiesApp;
}

type Row = Record<string, unknown>;

const OWED = ["owedToMeInCents", "ownShareInCents"];
const pick = (source: Row, keys: string[]): unknown[] => keys.map((key) => source[key]);

void test("R14: summary, cycles and dashboard over PostgreSQL return the memory example values and perform no writes", async () => {
    const app = postgresApp();
    const ana = await app.actor();
    const ok = async (promise: Promise<{ status: number; body: Body }>, status = 201): Promise<Body> => {
        const reply = await promise;
        assert.equal(reply.status, status, JSON.stringify(reply.body));
        return reply.body;
    };

    const azul = Account.create({
        id: randomUUID(),
        userId: ana.user.id,
        name: "Tarjeta Azul",
        type: AccountType.CREDIT,
        creditLimitInCents: 10_000_000,
        cutOffDay: 15,
        paymentDueDays: 20,
    });
    azul.applyMovement(MovementType.EXPENSE, Money.fromCents(350_000));
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: azul.id,
        description: "Laptop",
        totalAmountInCents: 240_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 40_000,
        schedule: { chargeDay: 15, today: { year: 2026, month: 10, day: 1 }, cycle: PurchaseCycle.NEXT },
    });
    purchase.chargeNext(15);
    purchase.chargeNext(15);
    azul.reserveCredit(purchase.remainingDebt);
    await repos.accountRepository.save(azul);
    await repos.installmentPurchaseRepository.save(purchase);
    const dinner = Movement.create({
        id: randomUUID(),
        accountId: azul.id,
        type: MovementType.EXPENSE,
        amountInCents: 100_000,
        category: null,
        description: "Cena",
        date: new Date("2026-12-01T18:00:00.000Z"),
    });
    const chargedInstallment = Movement.create({
        id: randomUUID(),
        accountId: azul.id,
        type: MovementType.EXPENSE,
        amountInCents: 40_000,
        category: null,
        description: "Laptop 2/6",
        date: new Date("2026-11-20T18:00:00.000Z"),
        installmentPurchaseId: purchase.id,
        installmentNumber: 2,
    });
    await repos.movementRepository.save(dinner);
    await repos.movementRepository.save(chargedInstallment);
    const debit = Account.create({ id: randomUUID(), userId: ana.user.id, name: "Nomina", type: AccountType.DEBIT });
    debit.applyMovement(MovementType.INCOME, Money.fromCents(100_000));
    await repos.accountRepository.save(debit);

    const contact = await ok(app.call("POST", "/api/v1/contactos", ana, { name: "Eva" }));
    const debt = (source: Row, amountInCents: number) =>
        ok(
            app.call("POST", "/api/v1/deudas-personales", ana, {
                contactId: contact.id,
                concept: "Deuda",
                amountInCents,
                source,
            }),
        );
    await debt({ type: "MOVEMENT", movementId: dinner.id }, 100_000);
    await debt({ type: "INSTALLMENT_PURCHASE", installmentPurchaseId: purchase.id }, 120_000);
    await debt({ type: "CASH_LOAN", accountId: debit.id }, 30_000);

    const eventsBefore = (await repos.eventRepository.readAfter(0, 100_000)).length;
    const summary = await ok(app.call("GET", `/api/v1/cuentas/${azul.id}/resumen`, ana), 200);
    assert.deepEqual(pick(summary, ["totalDebtInCents", ...OWED]), [510_000, 220_000, 290_000]);
    const debitSummary = await ok(app.call("GET", `/api/v1/cuentas/${debit.id}/resumen`, ana), 200);
    assert.deepEqual(pick(debitSummary, OWED), [30_000, null]);

    const cycle = await ok(app.call("GET", `/api/v1/cuentas/${azul.id}/ciclos`, ana), 200);
    assert.deepEqual(
        pick(cycle.totals as Row, [
            "cycleTotalInCents",
            "owedFromChargesInCents",
            "owedFromProjectedInCents",
            "owedToMeInCents",
            "ownShareInCents",
        ]),
        [180_000, 120_000, 20_000, 140_000, 40_000],
    );
    const closed = await ok(app.call("GET", `/api/v1/cuentas/${azul.id}/ciclos?cutOffDate=2026-11-15`, ana), 200);
    assert.equal((closed.totals as Row).ownShareInCents, null);

    const board = await ok(app.call("GET", "/api/v1/tablero", ana), 200);
    const cards = (board.owes as Row).cards as Row[];
    assert.deepEqual(pick(cards[0], ["usedCreditInCents", ...OWED]), [350_000, 220_000, 290_000]);
    const items = (board.accounts as Row).items as Row[];
    assert.deepEqual(pick(items.find((item) => item.name === "Nomina") ?? {}, OWED), [30_000, null]);
    assert.equal((await repos.eventRepository.readAfter(0, 100_000)).length, eventsBefore);
});
