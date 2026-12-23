import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { rows, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./support/entities-support.js";

const GASTOS = "/api/v1/gastos";
const REPARTIR = "/api/v1/gastos/repartir";

const MESSAGES: Record<string, string> = {
    split_mismatch: "The shares do not add up to the required total.",
    unknown_category: "The category does not exist.",
    not_a_member: "The user is not a member of the household.",
    group_deleted: "The household does not exist or was deleted.",
    unknown_shopping_list: "The shopping list does not exist in this household.",
    split_required: "Changing the amount requires a new split.",
    share_below_minimum: "Every share must be at least one cent.",
};

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const ajeno = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
    const categoryId = await app.firstCategoryId();
    const base = { groupId: group.id, categoryId, description: "Cena", amountInCents: 1000 };
    const direct = (overrides: Body = {}): Body => ({
        ...base,
        split: [
            { userId: ana.user.id, amountInCents: 600 },
            { userId: beto.user.id, amountInCents: 400 },
        ],
        ...overrides,
    });
    const equal = (overrides: Body = {}): Body => ({
        ...base,
        splitType: "equal",
        participants: [{ userId: ana.user.id }, { userId: beto.user.id }],
        ...overrides,
    });
    return { ana, beto, ajeno, admin, group, categoryId, direct, equal };
}

function assertRejected(reply: Reply, field: string, reason: string): void {
    assert.equal(reply.status, 422, JSON.stringify(reply.body));
    assert.deepEqual(reply.body.error, {
        code: "unprocessable_entity",
        message: "The request parameters could not be processed.",
        details: [{ field, reason, message: MESSAGES[reason] }],
    });
}

function assertForbidden(reply: Reply): void {
    assert.equal(reply.status, 403);
    assert.equal((reply.body.error as Body).details, undefined);
}

const stored = async (app: EntitiesApp, who: Actor, groupId: string): Promise<number> =>
    rows((await app.call("GET", `${GASTOS}?grupo=${groupId}`, who)).body).length;

void test("R1: la suma que no cuadra señala participants en el reparto y split en POST y PATCH", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, direct, equal } = await household(app);
        const percentage = equal({
            splitType: "percentage",
            participants: [
                { userId: ana.user.id, basisPoints: 5000 },
                { userId: beto.user.id, basisPoints: 4000 },
            ],
        });
        assertRejected(await app.call("POST", REPARTIR, ana, percentage), "participants", "split_mismatch");
        const exact = equal({ splitType: "exact", participants: [{ userId: ana.user.id, amountInCents: 999 }] });
        assertRejected(await app.call("POST", REPARTIR, ana, exact), "participants", "split_mismatch");
        const short = direct({ split: [{ userId: ana.user.id, amountInCents: 999 }] });
        assertRejected(await app.call("POST", GASTOS, ana, short), "split", "split_mismatch");
        assert.equal(await stored(app, ana, group.id), 0);

        const created = await app.call("POST", GASTOS, ana, direct());
        const path = `${GASTOS}/${String(created.body.id)}`;
        const patch = { split: [{ userId: ana.user.id, amountInCents: 1 }] };
        assertRejected(await app.call("PATCH", path, ana, patch), "split", "split_mismatch");
    });
});

void test("R2 y R6: categoría inexistente, con una sola causa en el orden de comprobación", async () => {
    await withEntities(async (app) => {
        const { ana, ajeno, direct, equal } = await household(app);
        const categoryId = randomUUID();
        const outsider = [{ userId: ajeno.user.id }];
        assertRejected(
            await app.call("POST", REPARTIR, ana, equal({ categoryId, participants: outsider })),
            "categoryId",
            "unknown_category",
        );
        const short = direct({ categoryId, split: [{ userId: ana.user.id, amountInCents: 1 }] });
        assertRejected(await app.call("POST", GASTOS, ana, short), "categoryId", "unknown_category");
        const mismatch = equal({
            categoryId,
            splitType: "exact",
            participants: [{ userId: ana.user.id, amountInCents: 1 }],
        });
        assertRejected(await app.call("POST", REPARTIR, ana, mismatch), "participants", "split_mismatch");

        const created = await app.call("POST", GASTOS, ana, direct());
        const patch = await app.call("PATCH", `${GASTOS}/${String(created.body.id)}`, ana, { categoryId });
        assertRejected(patch, "categoryId", "unknown_category");
    });
});

void test("R3: not_a_member señala el primer campo que falla y no distingue usuarios inexistentes", async () => {
    await withEntities(async (app) => {
        const { ana, ajeno, admin, direct, equal } = await household(app);
        const pair = (userId: string) => [{ userId: ana.user.id }, { userId }];
        const existing = await app.call("POST", REPARTIR, ana, equal({ participants: pair(ajeno.user.id) }));
        assertRejected(existing, "participants.1.userId", "not_a_member");
        const missing = await app.call("POST", REPARTIR, ana, equal({ participants: pair(randomUUID()) }));
        assert.deepEqual(missing.body, existing.body);

        const split = [{ userId: ajeno.user.id, amountInCents: 1000 }];
        assertRejected(await app.call("POST", GASTOS, ana, direct({ split })), "split.0.userId", "not_a_member");
        const payer = direct({ paidBy: ajeno.user.id, split });
        assertRejected(await app.call("POST", GASTOS, ana, payer), "paidBy", "not_a_member");
        assertRejected(await app.call("POST", GASTOS, admin, direct()), "paidBy", "not_a_member");
        assertRejected(await app.call("POST", REPARTIR, admin, equal()), "paidBy", "not_a_member");

        const created = await app.call("POST", GASTOS, ana, direct());
        const patch = {
            split: [
                { userId: ana.user.id, amountInCents: 500 },
                { userId: ajeno.user.id, amountInCents: 500 },
            ],
        };
        const edited = await app.call("PATCH", `${GASTOS}/${String(created.body.id)}`, ana, patch);
        assertRejected(edited, "split.1.userId", "not_a_member");
    });
});

void test("R4 y R14: hogar eliminado o inexistente da group_deleted a quien pertenece y 403 sin details al ajeno", async () => {
    await withEntities(async (app) => {
        const { ana, ajeno, admin, group, direct, equal } = await household(app);
        const unknown = randomUUID();
        assertRejected(await app.call("POST", GASTOS, admin, direct({ groupId: unknown })), "groupId", "group_deleted");
        assertForbidden(await app.call("POST", GASTOS, ajeno, direct({ groupId: unknown })));
        assertForbidden(await app.call("POST", GASTOS, ajeno, direct()));

        await app.repos.groupRepository.softDelete(group.id, new Date());
        assertRejected(await app.call("POST", GASTOS, ana, direct()), "groupId", "group_deleted");
        assertRejected(await app.call("POST", REPARTIR, ana, equal()), "groupId", "group_deleted");
        assertForbidden(await app.call("POST", REPARTIR, ajeno, equal()));
    });
});

void test("R5: lista de compras inexistente y monto nuevo sin reparto", async () => {
    await withEntities(async (app) => {
        const { ana, direct } = await household(app);
        const shoppingListId = randomUUID();
        const rejected = await app.call("POST", GASTOS, ana, direct({ shoppingListId }));
        assertRejected(rejected, "shoppingListId", "unknown_shopping_list");

        const created = await app.call("POST", GASTOS, ana, direct());
        const path = `${GASTOS}/${String(created.body.id)}`;
        const listed = await app.call("PATCH", path, ana, { shoppingListId });
        assertRejected(listed, "shoppingListId", "unknown_shopping_list");
        const amount = await app.call("PATCH", path, ana, { amountInCents: 2000 });
        assertRejected(amount, "split", "split_required");
    });
});

void test("R13: equal, percentage y shares con una parte de 0 centavos no crean el gasto", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, equal } = await household(app);
        const bodies = [
            equal({ amountInCents: 1 }),
            equal({
                amountInCents: 100,
                splitType: "percentage",
                participants: [
                    { userId: ana.user.id, basisPoints: 1 },
                    { userId: beto.user.id, basisPoints: 9999 },
                ],
            }),
            equal({
                amountInCents: 100,
                splitType: "shares",
                participants: [
                    { userId: ana.user.id, shares: 1 },
                    { userId: beto.user.id, shares: 1000 },
                ],
            }),
        ];
        for (const body of bodies) {
            assertRejected(await app.call("POST", REPARTIR, ana, body), "participants", "share_below_minimum");
        }
        assert.equal(await stored(app, ana, group.id), 0);

        const limit = await app.call("POST", REPARTIR, ana, equal({ amountInCents: 2 }));
        assert.equal(limit.status, 201);
        assert.deepEqual(
            (limit.body.participations as Body[]).map((share) => share.amountInCents),
            [1, 1],
        );
    });
});

void test("R13: una participación ya guardada con 0 centavos se sigue leyendo", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group } = await household(app);
        const expense = await app.seedExpense({
            group,
            paidBy: ana.user,
            split: [
                [ana.user, 1000],
                [beto.user, 0],
            ],
        });
        const reply = await app.call("GET", `${GASTOS}/${expense.id}`, ana);
        assert.equal(reply.status, 200);
        assert.deepEqual(
            (reply.body.participations as Body[]).map((share) => share.amountInCents),
            [1000, 0],
        );
    });
});
