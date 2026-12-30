import { test } from "node:test";
import assert from "node:assert/strict";
import { CalculateGroupBalance } from "../src/application/use-cases/calculate-group-balance.js";
import { GetMonthlyReport } from "../src/application/use-cases/reports/get-monthly-report.js";
import type { MonthFilter } from "../src/application/month-range.js";
import { GetGroupLedger } from "../src/application/use-cases/get-group-ledger.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import type { ILoanRepository } from "../src/domain/repositories/loan-repository.js";
import { withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";

const noLoans: ILoanRepository = {
    findById: () => Promise.resolve(null),
    findByGroup: () => Promise.resolve([]),
    search: () => Promise.resolve({ items: [], total: 0 }),
    save: () => Promise.resolve(),
};

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
    return { ana, beto, group, categoryId: await app.firstCategoryId() };
}

const analytics = (app: EntitiesApp, groupId: string, userId: string, month: MonthFilter) => ({
    balance: new CalculateGroupBalance(
        app.repos.expenseRepository,
        app.repos.expenseParticipationRepository,
        noLoans,
    ).execute(groupId),
    ledger: new GetGroupLedger(app.repos.expenseRepository, app.repos.expenseParticipationRepository, noLoans).execute(
        groupId,
    ),
    report: new GetMonthlyReport({
        accounts: app.repos.accountRepository,
        groups: app.repos.groupRepository,
        memberships: app.repos.groupMembershipRepository,
        reportData: app.repos.reportDataRepository,
        installmentPurchases: app.repos.installmentPurchaseRepository,
    }).execute({ context: { ownerUserId: userId, role: UserRole.MEMBER }, groupId, month }),
});

void test("un gasto y una participación eliminados por HTTP desaparecen del balance, el libro mayor y el reporte", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, categoryId } = await household(app);
        const date = "2026-05-15T12:00:00Z";
        const body = (cents: number, split: Body[]): Body => ({
            groupId: group.id,
            categoryId,
            description: "Gasto",
            amountInCents: cents,
            date,
            split,
        });
        const kept = await app.call(
            "POST",
            "/api/v1/gastos",
            ana,
            body(1000, [
                { userId: ana.user.id, amountInCents: 500 },
                { userId: beto.user.id, amountInCents: 500 },
            ]),
        );
        const removed = await app.call(
            "POST",
            "/api/v1/gastos",
            beto,
            body(3000, [{ userId: ana.user.id, amountInCents: 3000 }]),
        );
        assert.equal(kept.status, 201);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${String(removed.body.id)}`, beto)).status, 204);

        const first = analytics(app, group.id, ana.user.id, { year: 2026, month: 5 });
        assert.deepEqual((await first.balance).nets, [
            { userId: ana.user.id, net: 500 },
            { userId: beto.user.id, net: -500 },
        ]);
        assert.deepEqual(
            (await first.ledger).map((entry) => entry.id),
            [kept.body.id],
        );
        const paid = (await first.report).byPerson;
        assert.deepEqual(
            paid.find((person) => person.userId === ana.user.id),
            { userId: ana.user.id, paidInCents: 1000, owedInCents: 500 },
        );

        const share = (kept.body.participations as Body[]).find((entry) => entry.userId === beto.user.id);
        assert.equal((await app.call("DELETE", `/api/v1/participaciongastos/${String(share?.id)}`, ana)).status, 204);
        const second = analytics(app, group.id, ana.user.id, { year: 2026, month: 5 });
        assert.deepEqual((await second.balance).nets, [{ userId: ana.user.id, net: 0 }]);
        assert.deepEqual(
            (await second.report).byPerson.find((person) => person.userId === ana.user.id),
            {
                userId: ana.user.id,
                paidInCents: 1000,
                owedInCents: 1000,
            },
        );
    });
});

void test("el libro mayor reporta la parte implícita del pagador y los saldos siguen sumando cero", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group } = await household(app);
        const expense = await app.seedExpense({
            group,
            paidBy: ana.user,
            amountInCents: 900,
            split: [[beto.user, 300]],
        });
        const result = analytics(app, group.id, ana.user.id, { year: 2026, month: 11 });
        const [entry] = await result.ledger;
        assert.equal(entry.id, expense.id);
        assert.equal(entry.implicitPayerShareInCents, 600);
        const nets = (await result.balance).nets;
        assert.deepEqual(
            nets.map((net) => net.net),
            [300, -300],
        );
        assert.equal(
            nets.reduce((sum, net) => sum + net.net, 0),
            0,
        );
    });
});

void test("crear hijos bajo un hogar o un gasto eliminados da 422 y nada se mueve a un padre eliminado", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, categoryId } = await household(app);
        const expense = await app.seedExpense({ group, paidBy: ana.user });
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${expense.id}`, ana)).status, 204);
        const share = await app.call("POST", "/api/v1/participaciongastos", ana, {
            expenseId: expense.id,
            userId: beto.user.id,
            amountInCents: 10,
        });
        assert.equal(share.status, 422);

        assert.equal((await app.call("DELETE", `/api/v1/grupohogares/${group.id}`, ana)).status, 204);
        const calls: [string, Body][] = [
            [
                "/api/v1/gastos",
                {
                    groupId: group.id,
                    categoryId,
                    description: "X",
                    amountInCents: 10,
                    split: [{ userId: ana.user.id, amountInCents: 10 }],
                },
            ],
            [
                "/api/v1/liquidaciones",
                { groupId: group.id, fromUserId: ana.user.id, toUserId: beto.user.id, amountInCents: 10 },
            ],
        ];
        for (const [path, body] of calls) {
            assert.equal((await app.call("POST", path, ana, body)).status, 422, path);
        }
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana)).status, 404);
        const invitations = `/api/v1/grupohogares/${group.id}/invitaciones`;
        assert.equal((await app.call("POST", invitations, ana, {})).status, 404);
    });
});

void test("borrar un gasto no toca liquidaciones ni miembros: solo sus participaciones", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group } = await household(app);
        const expense = await app.seedExpense({ group, paidBy: ana.user, split: [[beto.user, 100]] });
        const settlement = await app.seedSettlement({ group, from: beto.user, to: ana.user });
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${expense.id}`, ana)).status, 204);
        assert.equal((await app.call("GET", `/api/v1/liquidaciones/${settlement.id}`, ana)).status, 200);
        assert.equal((await app.repos.groupMembershipRepository.findByGroup(group.id)).length, 2);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${group.id}`, ana)).status, 200);
    });
});

void test("las bajas físicas de usuarios, categorías y miembros no dejan rastro y las lógicas conservan la fila", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const { ana, beto, group } = await household(app);
        const extra = await app.actor();
        const categories = `/api/v1/grupos/${group.id}/categorias`;
        const category = await app.call("POST", categories, ana, { name: "Temporal" });
        assert.equal((await app.call("DELETE", `${categories}/${String(category.body.id)}`, ana)).status, 204);
        assert.deepEqual(await app.repos.ownCategoryRepository.listByScope({ groupId: group.id }), []);

        assert.equal((await app.call("DELETE", `/api/v1/usuarios/${extra.user.id}`, admin)).status, 204);
        assert.equal((await app.repos.userRepository.findById(extra.user.id))?.isDeleted(), true);

        assert.equal(
            (await app.call("DELETE", `/api/v1/grupohogares/${group.id}/miembros/${beto.user.id}`, ana)).status,
            204,
        );
        assert.equal(await app.repos.groupMembershipRepository.find(group.id, beto.user.id), null);

        const expense = await app.seedExpense({ group, paidBy: ana.user });
        await app.call("DELETE", `/api/v1/gastos/${expense.id}`, ana);
        assert.ok((await app.repos.expenseRepository.findById(expense.id, { includeDeleted: true }))?.deletedAt);
        assert.equal(await app.repos.expenseRepository.findById(expense.id), null);
    });
});
