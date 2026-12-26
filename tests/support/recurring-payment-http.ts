import assert from "node:assert/strict";
import { UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const RECURRING = "/api/v1/pagos-recurrentes";
export const ACCOUNTS = "/api/v1/cuentas";
// Mediodia en la zona de negocio: hoy es 2026-12-10 sin importar cuando corra la prueba.
export const FIXED_NOW = new Date("2026-12-10T18:00:00.000Z");

export const paymentBody = (accountId: string, extra: Body = {}): Body => ({
    name: "Internet",
    amountInCents: 59900,
    frequency: "MONTHLY",
    payDay: 12,
    accountId,
    ...extra,
});

export async function recurringHttpWorld(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const lectorGlobal = await app.actor(UserRole.READER);
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);

    const account = async (who: Actor, body: Body = { name: "Debito", type: "DEBIT" }): Promise<string> => {
        const reply = await app.call("POST", ACCOUNTS, who, body);
        assert.equal(reply.status, 201);
        return String(reply.body.id);
    };
    const fund = async (who: Actor, accountId: string, amountInCents = 1_000_000): Promise<void> => {
        const reply = await app.call("POST", `${ACCOUNTS}/${accountId}/movimientos`, who, {
            type: "INCOME",
            amountInCents,
            description: "Saldo",
            date: "2026-12-01T18:00:00.000Z",
        });
        assert.equal(reply.status, 201);
    };
    const card = (who: Actor, extra: Body = {}) =>
        account(who, {
            name: "Tarjeta",
            type: "CREDIT",
            creditLimitInCents: 1_000_000,
            cutOffDay: 15,
            paymentDueDays: 20,
            ...extra,
        });

    const create = (who: Actor | undefined, body: unknown): Promise<Reply> => app.call("POST", RECURRING, who, body);
    const payment = async (who: Actor, body: Body): Promise<Body> => {
        const reply = await create(who, body);
        assert.equal(reply.status, 201);
        return reply.body;
    };
    const get = (who: Actor | undefined, id: string) => app.call("GET", `${RECURRING}/${id}`, who);
    const list = (who: Actor | undefined, query = "") =>
        app.call("GET", `${RECURRING}${query === "" ? "" : `?${query}`}`, who);
    const put = (who: Actor | undefined, id: string, body: unknown) => app.call("PUT", `${RECURRING}/${id}`, who, body);
    const remove = (who: Actor | undefined, id: string) => app.call("DELETE", `${RECURRING}/${id}`, who);
    const occurrences = (who: Actor | undefined, query: string) =>
        app.call("GET", `${RECURRING}/ocurrencias?${query}`, who);
    const confirm = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("POST", `${RECURRING}/${id}/confirmaciones`, who, body);

    return {
        app,
        ana,
        beto,
        lectorGlobal,
        admin,
        account,
        fund,
        card,
        create,
        payment,
        get,
        list,
        put,
        remove,
        occurrences,
        confirm,
    };
}

export type RecurringWorld = Awaited<ReturnType<typeof recurringHttpWorld>>;

export async function withRecurringWorld(
    run: (world: RecurringWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
    now: Date = FIXED_NOW,
): Promise<void> {
    const extra = typeof overrides === "function" ? overrides : () => overrides;
    const app = await startEntitiesApp((repos) => ({ now: () => now, ...extra(repos) }));
    try {
        await run(await recurringHttpWorld(app), app);
    } finally {
        await app.close();
    }
}
