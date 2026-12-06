import assert from "node:assert/strict";
import { Account } from "../../src/domain/entities/account.js";
import { AccountType, GroupRole, MovementType, UserRole } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const INVESTMENTS = "/api/v1/inversiones";

// Hogar de pruebas: ana administra, beto y carla son miembros, lector solo lee y ajeno no pertenece.
export async function investmentHttpWorld(app: EntitiesApp) {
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

    const investmentBody = (overrides: Body = {}): Body => ({ groupId: group.id, name: "Fondo", ...overrides });
    const create = (who: Actor | undefined, overrides: Body = {}): Promise<Reply> =>
        app.call("POST", INVESTMENTS, who, investmentBody(overrides));
    const investment = async (overrides: Body = {}, who: Actor = ana): Promise<Body> => {
        const reply = await create(who, overrides);
        assert.equal(reply.status, 201);
        return reply.body;
    };
    const get = (who: Actor | undefined, id: string) => app.call("GET", `${INVESTMENTS}/${id}`, who);
    const list = (who: Actor | undefined, query = "") =>
        app.call("GET", `${INVESTMENTS}?grupo=${group.id}${query === "" ? "" : `&${query}`}`, who);
    const contribute = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("POST", `${INVESTMENTS}/${id}/aportes`, who, body);
    const contributions = (who: Actor | undefined, id: string, query = "") =>
        app.call("GET", `${INVESTMENTS}/${id}/aportes${query === "" ? "" : `?${query}`}`, who);
    const registerReturn = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("POST", `${INVESTMENTS}/${id}/rendimientos`, who, body);
    const returns = (who: Actor | undefined, id: string, query = "") =>
        app.call("GET", `${INVESTMENTS}/${id}/rendimientos${query === "" ? "" : `?${query}`}`, who);

    // Cuenta personal con saldo inicial, sembrada sobre el repositorio (el ingreso no es lo que se prueba).
    const account = async (who: Actor, balanceInCents: number): Promise<Account> => {
        const created = Account.create({
            id: crypto.randomUUID(),
            userId: who.user.id,
            name: "Cuenta",
            type: AccountType.DEBIT,
        });
        if (balanceInCents > 0) created.applyMovement(MovementType.INCOME, Money.fromCents(balanceInCents));
        await app.repos.accountRepository.save(created);
        return created;
    };
    const balance = async (who: Actor, id: string): Promise<number> => {
        const reply = await app.call("GET", `/api/v1/accounts/${id}`, who);
        assert.equal(reply.status, 200);
        return Number(reply.body.balanceInCents);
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
        investmentBody,
        create,
        investment,
        get,
        list,
        contribute,
        contributions,
        registerReturn,
        returns,
        account,
        balance,
    };
}

export type InvestmentHttpWorld = Awaited<ReturnType<typeof investmentHttpWorld>>;

export async function withInvestmentWorld(
    run: (world: InvestmentHttpWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startEntitiesApp(overrides);
    try {
        await run(await investmentHttpWorld(app), app);
    } finally {
        await app.close();
    }
}
