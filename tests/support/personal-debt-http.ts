import assert from "node:assert/strict";
import { AccountType, UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const DEBTS = "/api/v1/deudas-personales";
export const CONTACTS_PATH = "/api/v1/contactos";
export const ACCOUNTS_PATH = "/api/v1/cuentas";

export async function debtHttpWorld(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const lectorGlobal = await app.actor(UserRole.READER);
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);

    const call = (
        method: string,
        path: string,
        who: Actor | undefined,
        body?: unknown,
        headers?: Record<string, string>,
    ) => app.call(method, path, who, body, headers);
    const ok = async (reply: Promise<Reply>, status = 201): Promise<Body> => {
        const done = await reply;
        assert.equal(done.status, status, JSON.stringify(done.body));
        return done.body;
    };
    const contact = async (who: Actor, name = "Contacto"): Promise<string> =>
        String((await ok(call("POST", CONTACTS_PATH, who, { name }))).id);
    const account = async (
        who: Actor,
        type: AccountType,
        balanceInCents = 0,
        name = `Cuenta ${type}`,
    ): Promise<string> => {
        const body =
            type === AccountType.CREDIT
                ? { name, type, creditLimitInCents: 1_000_000, cutOffDay: 10, paymentDueDays: 20 }
                : { name, type };
        const id = String((await ok(call("POST", ACCOUNTS_PATH, who, body))).id);
        if (balanceInCents > 0) {
            await ok(
                call("POST", `${ACCOUNTS_PATH}/${id}/movimientos`, who, {
                    type: "INCOME",
                    amountInCents: balanceInCents,
                    description: "Saldo inicial",
                }),
            );
        }
        return id;
    };
    const movement = async (who: Actor, accountId: string, body: Body): Promise<Body> =>
        ok(call("POST", `${ACCOUNTS_PATH}/${accountId}/movimientos`, who, body));
    const movements = async (who: Actor, accountId: string): Promise<Body[]> =>
        (await ok(call("GET", `${ACCOUNTS_PATH}/${accountId}/movimientos?limit=100`, who), 200)).data as Body[];
    const balance = async (who: Actor, accountId: string): Promise<number> =>
        Number((await ok(call("GET", `${ACCOUNTS_PATH}/${accountId}`, who), 200)).balanceInCents);
    const create = (who: Actor | undefined, body: unknown, headers?: Record<string, string>) =>
        call("POST", DEBTS, who, body, headers);
    const get = (who: Actor | undefined, id: string) => call("GET", `${DEBTS}/${id}`, who);
    const list = (who: Actor | undefined, query = "") => call("GET", `${DEBTS}${query === "" ? "" : `?${query}`}`, who);
    const collect = (who: Actor | undefined, id: string, body: unknown, headers?: Record<string, string>) =>
        call("POST", `${DEBTS}/${id}/cobros`, who, body, headers);
    const cancel = (who: Actor | undefined, id: string, body: unknown = {}) =>
        call("POST", `${DEBTS}/${id}/anular`, who, body);
    const summary = (who: Actor | undefined) => call("GET", `${DEBTS}/resumen`, who);
    const collections = (who: Actor | undefined, id: string, query = "") =>
        call("GET", `${DEBTS}/${id}/cobros${query === "" ? "" : `?${query}`}`, who);

    return {
        app,
        ana,
        beto,
        lectorGlobal,
        admin,
        call,
        ok,
        contact,
        account,
        movement,
        movements,
        balance,
        create,
        get,
        list,
        collect,
        cancel,
        summary,
        collections,
    };
}

export type DebtWorld = Awaited<ReturnType<typeof debtHttpWorld>>;

export async function withDebtWorld(
    run: (world: DebtWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startEntitiesApp(overrides);
    try {
        await run(await debtHttpWorld(app), app);
    } finally {
        await app.close();
    }
}
