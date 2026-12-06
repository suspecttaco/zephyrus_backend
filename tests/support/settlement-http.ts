import assert from "node:assert/strict";
import { GroupRole, SettlementStatus, UserRole } from "../../src/domain/enums.js";
import { rows } from "./entities-support.js";
import type { Actor, EntitiesApp, Reply } from "./entities-support.js";

export const PREFIXES = ["/api/v1/liquidacionpagos", "/api/v1/liquidaciones"] as const;

export const SUFFIX_OF: Record<SettlementStatus, string> = {
    [SettlementStatus.CALCULATED_PENDING]: "calculada_pendiente",
    [SettlementStatus.NOTIFIED]: "notificada",
    [SettlementStatus.PAID_UNDER_REVIEW]: "pagada_en_revision",
    [SettlementStatus.VERIFIED_SETTLED]: "verificada_liquidada",
    [SettlementStatus.CANCELLED]: "anulada",
};

export type SettlementWorld = Awaited<ReturnType<typeof settlementWorld>>;

// ana administra el hogar, beto debe a carla; dani es miembro ajeno a la liquidacion y lector solo lee.
export async function settlementWorld(app: EntitiesApp, debt = 100) {
    const [ana, beto, carla, dani, lector, ajeno, lectorGlobal, adminGlobal] = [
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(UserRole.READER),
        await app.actor(UserRole.HOUSEHOLD_ADMIN),
    ];
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [carla.user, GroupRole.MEMBER],
        [dani.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    if (debt > 0) {
        const expense = await app.call("POST", "/api/v1/gastos", carla, {
            groupId: group.id,
            categoryId: await app.firstCategoryId(),
            description: "Compra",
            amountInCents: 300,
            split: [
                { userId: carla.user.id, amountInCents: 300 - debt },
                { userId: beto.user.id, amountInCents: debt },
            ],
        });
        assert.equal(expense.status, 201);
    }
    const create = async (amountInCents = 40, prefix: string = PREFIXES[0]): Promise<string> => {
        const reply = await app.call("POST", prefix, ana, {
            groupId: group.id,
            fromUserId: beto.user.id,
            toUserId: carla.user.id,
            amountInCents,
        });
        assert.equal(reply.status, 201);
        return String(reply.body.id);
    };
    const patch = (
        who: Actor | undefined,
        id: string,
        status: SettlementStatus,
        body?: unknown,
        prefix: string = PREFIXES[0],
    ) => app.call("PATCH", `${prefix}/${id}/${SUFFIX_OF[status]}`, who, body);
    // Lleva una liquidacion recien creada al estado pedido con los actores que corresponden a cada paso.
    const advance = async (id: string, status: SettlementStatus): Promise<void> => {
        const path: Record<SettlementStatus, [Actor, SettlementStatus][]> = {
            [SettlementStatus.CALCULATED_PENDING]: [],
            [SettlementStatus.NOTIFIED]: [[carla, SettlementStatus.NOTIFIED]],
            [SettlementStatus.PAID_UNDER_REVIEW]: [
                [carla, SettlementStatus.NOTIFIED],
                [beto, SettlementStatus.PAID_UNDER_REVIEW],
            ],
            [SettlementStatus.VERIFIED_SETTLED]: [
                [carla, SettlementStatus.NOTIFIED],
                [beto, SettlementStatus.PAID_UNDER_REVIEW],
                [carla, SettlementStatus.VERIFIED_SETTLED],
            ],
            [SettlementStatus.CANCELLED]: [[carla, SettlementStatus.CANCELLED]],
        };
        for (const [who, step] of path[status]) {
            const reply = await patch(who, id, step);
            assert.equal(reply.status, 200, `${step}: ${JSON.stringify(reply.body)}`);
        }
    };
    const balance = async (): Promise<number[]> => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/balance`, ana);
        assert.equal(reply.status, 200);
        return rows(reply.body).map((entry) => entry.amountInCents as number);
    };
    const get = async (id: string, prefix: string = PREFIXES[0]): Promise<Reply> =>
        app.call("GET", `${prefix}/${id}`, ana);
    const history = async (id: string, who: Actor = ana, prefix: string = PREFIXES[0]) => {
        const reply = await app.call("GET", `${prefix}/${id}/historial`, who);
        assert.equal(reply.status, 200);
        return rows(reply.body);
    };
    return {
        ana,
        beto,
        carla,
        dani,
        lector,
        ajeno,
        lectorGlobal,
        adminGlobal,
        group,
        create,
        patch,
        advance,
        balance,
        get,
        history,
    };
}
