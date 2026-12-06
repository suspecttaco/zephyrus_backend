import assert from "node:assert/strict";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { rows, startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const HOUSEHOLD_DEBTS = "/api/v1/deudas-hogar";

// Hogar de pruebas: ana administra, beto cobra, carla debe, dora tambien es miembro, lector solo lee y ajeno no pertenece.
export async function householdDebtWorld(app: EntitiesApp) {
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

    const newExpenseBody = (overrides: Body = {}, source: Body = {}): Body => ({
        groupId: group.id,
        debtorId: carla.user.id,
        concept: "Super",
        amountInCents: 3_000,
        source: { type: "NEW_EXPENSE", categoryId, description: "Super", spentInCents: 9_000, ...source },
        ...overrides,
    });
    const create = (who: Actor | undefined, body: Body = newExpenseBody(), headers?: Record<string, string>) =>
        app.call("POST", HOUSEHOLD_DEBTS, who, body, headers);
    const debt = async (who: Actor = beto, body: Body = newExpenseBody()): Promise<Body> => {
        const reply = await create(who, body);
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return reply.body;
    };
    const get = (who: Actor | undefined, id: string) => app.call("GET", `${HOUSEHOLD_DEBTS}/${id}`, who);
    const list = (who: Actor | undefined, query = "") =>
        app.call("GET", `${HOUSEHOLD_DEBTS}?grupo=${group.id}${query === "" ? "" : `&${query}`}`, who);
    const summary = (who: Actor | undefined) => app.call("GET", `${HOUSEHOLD_DEBTS}/resumen?grupo=${group.id}`, who);
    const post = (
        who: Actor | undefined,
        id: string,
        action: string,
        body?: unknown,
        headers?: Record<string, string>,
    ) => app.call("POST", `${HOUSEHOLD_DEBTS}/${id}/${action}`, who, body, headers);
    const collect = (who: Actor | undefined, id: string, amountInCents: unknown, headers?: Record<string, string>) =>
        post(who, id, "cobros", { amountInCents }, headers);
    const collections = (who: Actor | undefined, id: string, query = "") =>
        app.call("GET", `${HOUSEHOLD_DEBTS}/${id}/cobros${query === "" ? "" : `?${query}`}`, who);
    const dispute = (who: Actor | undefined, id: string, reason = "no fue asi") =>
        post(who, id, "disputar", { reason });
    const withdraw = (who: Actor | undefined, id: string) => post(who, id, "retirar-disputa", {});
    const resolve = (who: Actor | undefined, id: string, action: "KEEP" | "CANCEL") =>
        post(who, id, "resolver-disputa", { action });
    const cancel = (who: Actor | undefined, id: string) => post(who, id, "anular", {});

    const nets = async (who: Actor = ana): Promise<Map<string, number>> => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/balances`, who);
        assert.equal(reply.status, 200);
        return new Map(rows(reply.body).map((entry) => [String(entry.userId), Number(entry.netInCents)]));
    };
    const notices = async (who: Actor): Promise<Body[]> => {
        const reply = await app.call("GET", "/api/v1/notificaciones?limit=100", who);
        assert.equal(reply.status, 200);
        return rows(reply.body).filter((row) => row.householdDebtId !== null);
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
        newExpenseBody,
        create,
        debt,
        get,
        list,
        summary,
        post,
        collect,
        collections,
        dispute,
        withdraw,
        resolve,
        cancel,
        nets,
        notices,
    };
}

export type HouseholdDebtWorld = Awaited<ReturnType<typeof householdDebtWorld>>;

export async function withHouseholdDebtWorld(
    run: (world: HouseholdDebtWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startEntitiesApp(overrides);
    try {
        await run(await householdDebtWorld(app), app);
    } finally {
        await app.close();
    }
}

export type { Reply };
