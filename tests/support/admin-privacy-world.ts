import assert from "node:assert/strict";
import { GroupRole } from "../../src/domain/enums.js";
import type { Actor, Body, EntitiesApp } from "./entities-support.js";
import { installmentHttpWorld } from "./installment-http.js";

export const SECRETS = {
    anaAccount: "Cuenta-secreta-Ana",
    betoAccount: "Cuenta-secreta-Beto",
    anaMovement: "Movimiento-secreto-Ana",
    betoMovement: "Movimiento-secreto-Beto",
    anaPurchase: "Compra-secreta-Ana",
    betoPurchase: "Compra-secreta-Beto",
} as const;

export const SECRET_AMOUNTS = { anaMovement: 7_654_321, betoMovement: 8_765_432 } as const;

export interface PrivacyWorld {
    world: Awaited<ReturnType<typeof installmentHttpWorld>>;
    ana: Actor;
    beto: Actor;
    admin: Actor;
    anaAccountId: string;
    betoAccountId: string;
    anaPurchaseId: string;
    betoPurchaseId: string;
    groupId: string;
}

async function post(app: EntitiesApp, path: string, who: Actor, body: unknown): Promise<Body> {
    const reply = await app.call("POST", path, who, body);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body;
}

// Cuentas, movimientos y compra a plazos de dos usuarios por HTTP, un hogar con un gasto y un cambio de rol del admin.
export async function seedPrivacyWorld(app: EntitiesApp): Promise<PrivacyWorld> {
    const world = await installmentHttpWorld(app);
    const { ana, beto, admin } = world;
    const anaAccount = await post(app, "/api/v1/cuentas", ana, { name: SECRETS.anaAccount, type: "DEBIT" });
    const betoAccount = await post(app, "/api/v1/cuentas", beto, { name: SECRETS.betoAccount, type: "DEBIT" });
    const anaAccountId = String(anaAccount.id);
    const betoAccountId = String(betoAccount.id);
    await post(app, `/api/v1/cuentas/${anaAccountId}/movimientos`, ana, {
        type: "INCOME",
        amountInCents: SECRET_AMOUNTS.anaMovement,
        description: SECRETS.anaMovement,
    });
    await post(app, `/api/v1/cuentas/${betoAccountId}/movimientos`, beto, {
        type: "INCOME",
        amountInCents: SECRET_AMOUNTS.betoMovement,
        description: SECRETS.betoMovement,
    });
    const anaCard = await world.card(ana);
    const betoCard = await world.card(beto);
    const anaPurchase = await world.purchase(anaCard.id, { description: SECRETS.anaPurchase }, ana);
    const betoPurchase = await world.purchase(betoCard.id, { description: SECRETS.betoPurchase }, beto);
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [admin.user, GroupRole.READER],
    ]);
    await post(app, "/api/v1/gastos", ana, {
        groupId: group.id,
        categoryId: await app.firstCategoryId(),
        description: "Gasto compartido",
        amountInCents: 500,
        split: [
            { userId: ana.user.id, amountInCents: 250 },
            { userId: beto.user.id, amountInCents: 250 },
        ],
    });
    const role = await app.call("PATCH", `/api/v1/usuarios/${beto.user.id}/rol`, admin, { role: "READER" });
    assert.equal(role.status, 200, JSON.stringify(role.body));
    return {
        world,
        ana,
        beto,
        admin,
        anaAccountId,
        betoAccountId,
        anaPurchaseId: String(anaPurchase.id),
        betoPurchaseId: String(betoPurchase.id),
        groupId: group.id,
    };
}
