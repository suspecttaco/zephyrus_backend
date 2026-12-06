import assert from "node:assert/strict";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { rows, startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const LOANS = "/api/v1/prestamos";

// Hogar de pruebas: ana administra, beto presta, carla pide prestado, lector solo lee y ajeno no pertenece.
export async function loanHttpWorld(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const carla = await app.actor();
    const lector = await app.actor();
    const ajeno = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const lectorGlobal = await app.actor(UserRole.READER);
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [carla.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);

    const loanBody = (overrides: Body = {}): Body => ({
        groupId: group.id,
        lenderId: beto.user.id,
        borrowerId: carla.user.id,
        amountInCents: 10000,
        description: "renta",
        ...overrides,
    });
    const create = (who: Actor | undefined, overrides: Body = {}): Promise<Reply> =>
        app.call("POST", LOANS, who, loanBody(overrides));
    const loan = async (overrides: Body = {}): Promise<Body> => {
        const reply = await create(beto, overrides);
        assert.equal(reply.status, 201);
        return reply.body;
    };
    const get = (who: Actor | undefined, id: string) => app.call("GET", `${LOANS}/${id}`, who);
    const list = (who: Actor | undefined, query = "") =>
        app.call("GET", `${LOANS}?grupo=${group.id}${query === "" ? "" : `&${query}`}`, who);
    const pay = (who: Actor | undefined, id: string, amountInCents: unknown) =>
        app.call("POST", `${LOANS}/${id}/abonos`, who, { amountInCents });
    const liquidate = (who: Actor | undefined, id: string, body?: unknown) =>
        app.call("POST", `${LOANS}/${id}/liquidar`, who, body);
    const payments = (who: Actor | undefined, id: string, query = "") =>
        app.call("GET", `${LOANS}/${id}/abonos${query === "" ? "" : `?${query}`}`, who);

    const balance = async (who: Actor = ana): Promise<Body[]> => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/balance`, who);
        assert.equal(reply.status, 200);
        return rows(reply.body);
    };
    const nets = async (who: Actor = ana): Promise<Map<string, number>> => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/balances`, who);
        assert.equal(reply.status, 200);
        return new Map(rows(reply.body).map((entry) => [String(entry.userId), Number(entry.netInCents)]));
    };
    const debts = async (who: Actor = ana): Promise<Body[]> => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/deudas`, who);
        assert.equal(reply.status, 200);
        return rows(reply.body);
    };

    return {
        app,
        ana,
        beto,
        carla,
        lector,
        ajeno,
        admin,
        lectorGlobal,
        group,
        loanBody,
        create,
        loan,
        get,
        list,
        pay,
        liquidate,
        payments,
        balance,
        nets,
        debts,
    };
}

export type LoanHttpWorld = Awaited<ReturnType<typeof loanHttpWorld>>;

export async function withLoanWorld(
    run: (world: LoanHttpWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startEntitiesApp(overrides);
    try {
        await run(await loanHttpWorld(app), app);
    } finally {
        await app.close();
    }
}
