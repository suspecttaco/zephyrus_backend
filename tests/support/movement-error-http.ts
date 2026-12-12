import assert from "node:assert/strict";
import { UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import { DEFAULT_NOW } from "./installment-http.js";
import { seedCard, seedDebit } from "./card-payment-support.js";

export const MOVEMENT_DATE = "2026-12-01T12:00:00.000Z";
const FUNDS_MESSAGE = "The amount exceeds the available balance.";
const CREDIT_MESSAGE = "The amount exceeds the available credit.";

export async function movementErrorWorld(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const movementsPath = (accountId: string, movementId = ""): string =>
        `/api/v1/accounts/${accountId}/movements${movementId === "" ? "" : `/${movementId}`}`;
    const post = (who: Actor, accountId: string, body: Body): Promise<Reply> =>
        app.call("POST", movementsPath(accountId), who, { date: MOVEMENT_DATE, ...body });
    const put = (who: Actor, accountId: string, movementId: string, body: Body): Promise<Reply> =>
        app.call("PUT", movementsPath(accountId, movementId), who, { date: MOVEMENT_DATE, ...body });
    const remove = (who: Actor, accountId: string, movementId: string): Promise<Reply> =>
        app.call("DELETE", movementsPath(accountId, movementId), who);
    const debit = (funds: number, owner: Actor = ana) => seedDebit(app.repos, owner.user.id, funds);
    const card = (limit: number, debt = 0, owner: Actor = ana) =>
        seedCard(app.repos, owner.user.id, { limitInCents: limit, debtInCents: debt });

    async function fund(who: Actor, accountId: string, amountInCents: number): Promise<string> {
        const reply = await post(who, accountId, { type: "INCOME", amountInCents, description: "ingreso" });
        assert.equal(reply.status, 201);
        return reply.body.id as string;
    }

    async function snapshot(who: Actor, accountIds: string[]) {
        const accounts: Record<string, unknown> = {};
        const movements: Record<string, unknown> = {};
        for (const id of accountIds) {
            accounts[id] = (await app.call("GET", `/api/v1/accounts/${id}`, who)).body.balanceInCents;
            movements[id] = (await app.call("GET", `${movementsPath(id)}?limit=100`, who)).body.data;
        }
        const events = (await app.call("GET", "/api/v1/eventos?agregado=movement", who)).body.data;
        return { accounts, movements, events };
    }

    async function assertRejected(
        who: Actor,
        accountIds: string[],
        run: () => Promise<Reply>,
        expected: { code: "insufficient_funds" | "credit_limit_exceeded"; availableInCents: number },
    ): Promise<void> {
        const before = await snapshot(who, accountIds);
        const reply = await run();
        assert.equal(reply.status, 409);
        const error = reply.body.error as Body;
        assert.equal(error.code, expected.code);
        assert.deepEqual(error.details, [
            {
                field: "amountInCents",
                message: expected.code === "insufficient_funds" ? FUNDS_MESSAGE : CREDIT_MESSAGE,
                availableInCents: expected.availableInCents,
            },
        ]);
        assert.deepEqual(await snapshot(who, accountIds), before);
    }

    return { ana, beto, admin, post, put, remove, debit, card, fund, snapshot, assertRejected, movementsPath };
}

export type MovementErrorWorld = Awaited<ReturnType<typeof movementErrorWorld>>;

export async function withMovementErrorWorld(
    run: (world: MovementErrorWorld, app: EntitiesApp) => Promise<void>,
): Promise<void> {
    const app = await startEntitiesApp({ now: () => DEFAULT_NOW });
    try {
        await run(await movementErrorWorld(app), app);
    } finally {
        await app.close();
    }
}
