import { after, before, test } from "node:test";
import { chargeNextOn } from "../support/charge-next-installment.js";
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
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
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
import { myShareWorld } from "../support/my-share-http.js";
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

void test("R17: the dashboard over PostgreSQL returns the memory example values and performs no writes", async () => {
    const world = await myShareWorld(postgresApp());
    const { ana, beto, carla } = world;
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
        schedule: { chargeDay: 15, today: { year: 2026, month: 10, day: 1 }, cycle: null },
    });
    chargeNextOn(purchase, 15);
    chargeNextOn(purchase, 15);
    azul.reserveCredit(purchase.remainingDebt);
    await repos.accountRepository.save(azul);
    await repos.installmentPurchaseRepository.save(purchase);
    const sinCorte = Account.create({
        id: randomUUID(),
        userId: ana.user.id,
        name: "Tarjeta Roja",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
    });
    await repos.accountRepository.save(sinCorte);

    const cash = await ok(world.app.call("POST", "/api/v1/accounts", ana, { name: "Efectivo", type: "CASH" }));
    await ok(
        world.app.call("POST", `/api/v1/accounts/${String(cash.id)}/movements`, ana, {
            type: "INCOME",
            amountInCents: 1_000_000,
            description: "Saldo",
        }),
    );
    const contact = await ok(world.app.call("POST", "/api/v1/contactos", ana, { name: "Carlos" }));
    const debts = [90_000, 30_000];
    const created: string[] = [];
    for (const amountInCents of debts) {
        const debt = await ok(
            world.app.call("POST", "/api/v1/deudas-personales", ana, {
                contactId: contact.id,
                concept: "Prestamo",
                amountInCents,
                source: { type: "CASH_LOAN", accountId: cash.id },
            }),
        );
        created.push(String(debt.id));
    }
    await ok(world.app.call("POST", `/api/v1/deudas-personales/${created[0]}/cobros`, ana, { amountInCents: 10_000 }));
    await world.expense(carla, [
        [ana, 80_000],
        [carla, 80_000],
    ]);
    await world.loan(ana, beto, 120_000);

    const eventsBefore = (await repos.eventRepository.readAfter(0, 100_000)).length;
    const reply = await world.app.call("GET", "/api/v1/tablero", ana);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const body = reply.body;
    assert.equal((await repos.eventRepository.readAfter(0, 100_000)).length, eventsBefore);

    const owes = body.owes as Row;
    assert.deepEqual(owes.month, {
        month: "2026-12",
        cardsInCents: 350_000,
        householdsInCents: 80_000,
        totalInCents: 430_000,
    });
    const cards = owes.cards as Row[];
    assert.deepEqual(
        cards.map((card) => [card.name, card.nextPaymentDueDate, card.installmentDebtInCents, card.totalDebtInCents]),
        [
            ["Tarjeta Azul", "2027-01-04", 160_000, 510_000],
            ["Tarjeta Roja", null, 0, 0],
        ],
    );
    const owed = body.owed as Row;
    assert.deepEqual(
        [owed.householdsInCents, owed.personalDebtsInCents, owed.totalInCents],
        [120_000, 110_000, 230_000],
    );
    assert.equal(body.netInCents, -200_000);
    assert.equal(body.reconciled, true);
    assert.deepEqual(
        ((body.upcoming as Row).items as Row[]).map((item) => [item.kind, item.dueDate, item.amountInCents]),
        [
            ["CARD_PAYMENT", "2026-12-05", 350_000],
            ["INSTALLMENT", "2026-12-15", 40_000],
        ],
    );
    assert.equal((body.accounts as Row).creditUsedInCents, 350_000);
    assert.equal(
        ((owed.persons as Row[]).find((p) => p.kind === "CONTACT") ?? assert.fail("contact missing")).dueNowInCents,
        110_000,
    );
    assert.equal(((body.monthMovements as Row).incomeCount as number) >= 1, true);
});
