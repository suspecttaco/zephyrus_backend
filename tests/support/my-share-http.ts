import assert from "node:assert/strict";
import { UTILITIES_CATEGORY_ID } from "../../src/domain/expense-category-catalog.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { rows, startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export { UTILITIES_CATEGORY_ID };

// Hogar de pruebas: ana administra, beto y carla son miembros, dora tambien, lector solo lee y ajeno no pertenece.
export async function myShareWorld(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const carla = await app.actor();
    const dora = await app.actor();
    const lector = await app.actor();
    const ajeno = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [carla.user, GroupRole.MEMBER],
        [dora.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    const categoryId = await app.firstCategoryId();
    const ids = (...actors: Actor[]) => actors.map((actor) => actor.user.id);

    const expense = async (
        payer: Actor,
        split: [Actor, number][],
        extra: Body = {},
        groupId: string = group.id,
    ): Promise<Body> => {
        const reply = await app.call("POST", "/api/v1/gastos", payer, {
            groupId,
            categoryId,
            description: "Gasto",
            amountInCents: split.reduce((sum, [, cents]) => sum + cents, 0),
            split: split.map(([who, cents]) => ({ userId: who.user.id, amountInCents: cents })),
            ...extra,
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return reply.body;
    };
    const shoppingList = async (who: Actor = ana, name = "Despensa semanal", groupId: string = group.id) => {
        const reply = await app.call("POST", "/api/v1/listas-compras", who, { groupId, name });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    const householdDebt = async (creditor: Actor, debtor: Actor, amountInCents: number, concept = "Concepto N50") => {
        const reply = await app.call("POST", "/api/v1/deudas-hogar", creditor, {
            groupId: group.id,
            debtorId: debtor.user.id,
            concept,
            notes: "nota privada",
            amountInCents,
            source: { type: "NEW_EXPENSE", categoryId, description: "Pago por otro", spentInCents: amountInCents },
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    const collect = async (creditor: Actor, debtId: string, amountInCents: number) => {
        const reply = await app.call("POST", `/api/v1/deudas-hogar/${debtId}/cobros`, creditor, { amountInCents });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
    };
    const loan = async (lender: Actor, borrower: Actor, amountInCents: number, description = "Prestamo") => {
        const reply = await app.call("POST", "/api/v1/prestamos", lender, {
            groupId: group.id,
            lenderId: lender.user.id,
            borrowerId: borrower.user.id,
            amountInCents,
            description,
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    const loanPayment = async (borrower: Actor, loanId: string, amountInCents: number) => {
        const reply = await app.call("POST", `/api/v1/prestamos/${loanId}/abonos`, borrower, { amountInCents });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
    };
    const settle = async (from: Actor, to: Actor, amountInCents: number, groupId: string = group.id) => {
        const reply = await app.call("POST", "/api/v1/liquidaciones/saldar", from, {
            groupId,
            fromUserId: from.user.id,
            toUserId: to.user.id,
            amountInCents,
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };

    // Escenario numerico de design.md: ana termina con +4000 (carla +3500, beto +500).
    const designScenario = async () => {
        await expense(ana, [
            [ana, 3_000],
            [beto, 3_000],
            [carla, 3_000],
        ]);
        const list = await shoppingList(beto);
        await expense(
            beto,
            [
                [ana, 1_500],
                [beto, 1_500],
                [carla, 1_500],
            ],
            { shoppingListId: list },
        );
        await expense(
            carla,
            [
                [ana, 1_000],
                [carla, 2_000],
            ],
            { categoryId: UTILITIES_CATEGORY_ID },
        );
        const debt = await householdDebt(ana, carla, 2_000);
        await collect(ana, debt, 500);
        const loanId = await loan(beto, ana, 1_000);
        return { list, debt, loanId };
    };

    const path = (suffix = "", groupId: string = group.id) => `/api/v1/grupos/${groupId}/mi-parte${suffix}`;
    const summary = (who: Actor | undefined, groupId?: string): Promise<Reply> =>
        app.call("GET", path("", groupId), who);
    const detail = (who: Actor | undefined, query = "", groupId?: string): Promise<Reply> =>
        app.call("GET", path(`/detalle${query === "" ? "" : `?${query}`}`, groupId), who);
    const data = async (who: Actor, groupId?: string): Promise<Body> => {
        const reply = await summary(who, groupId);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        return reply.body.data as Body;
    };
    const lines = async (who: Actor, query = "limit=100"): Promise<Body[]> => {
        const reply = await detail(who, query);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        return rows(reply.body);
    };
    const nets = async (who: Actor = ana): Promise<Map<string, number>> => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/balances`, who);
        assert.equal(reply.status, 200);
        return new Map(rows(reply.body).map((entry) => [String(entry.userId), Number(entry.netInCents)]));
    };
    const pairs = async (who: Actor = ana): Promise<Map<string, number>> => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/balance`, who);
        assert.equal(reply.status, 200);
        const result = new Map<string, number>();
        for (const entry of rows(reply.body)) {
            const cents = Number(entry.amountInCents);
            result.set(`${String(entry.debtorId)}>${String(entry.creditorId)}`, cents);
        }
        return result;
    };

    return {
        app,
        ana,
        beto,
        carla,
        dora,
        lector,
        ajeno,
        admin,
        group,
        categoryId,
        ids,
        expense,
        shoppingList,
        householdDebt,
        collect,
        loan,
        loanPayment,
        settle,
        designScenario,
        path,
        summary,
        detail,
        data,
        lines,
        nets,
        pairs,
    };
}

export type MyShareWorld = Awaited<ReturnType<typeof myShareWorld>>;

export async function withMyShareWorld(
    run: (world: MyShareWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startEntitiesApp(overrides);
    try {
        await run(await myShareWorld(app), app);
    } finally {
        await app.close();
    }
}

export type { Reply };
