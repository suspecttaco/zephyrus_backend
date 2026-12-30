import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Actor, Body } from "./support/entities-support.js";
import { INSTALLMENT_PURCHASES } from "./support/installment-http.js";
import { withPostingDateWorld, type PostingDateWorld } from "./support/posting-date-http.js";
import type { EntitiesApp } from "./support/entities-support.js";

const CATEGORIES = "/api/v1/categorias";

function editing(world: PostingDateWorld, app: EntitiesApp) {
    const edit = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("PATCH", `${INSTALLMENT_PURCHASES}/${id}`, who, body);
    const simulate = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/simular`, who, body);
    const edited = async (id: string, body: unknown): Promise<Body> => {
        const reply = await edit(world.ana, id, body);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        return reply.body;
    };
    const ownCategory = async (name: string, who: Actor = world.ana): Promise<string> => {
        const reply = await app.call("POST", CATEGORIES, who, { name });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    const archive = (id: string) => app.call("DELETE", `${CATEGORIES}/${id}`, world.ana);
    const texts = async (accountId: string) =>
        (await world.charges(accountId))
            .map((movement) => `${movement.description}|${String(movement.category)}`)
            .sort();
    return { edit, simulate, edited, ownCategory, archive, texts };
}

const withEditing = (
    run: (world: PostingDateWorld & ReturnType<typeof editing>, app: EntitiesApp) => Promise<void>,
): Promise<void> => withPostingDateWorld((world, app) => run({ ...world, ...editing(world, app) }, app));

const errorsOf = (body: Body) => (body as { error: { details: Body[] } }).error.details;

void test("N102 R5, R6: la categoria del alta queda en la compra, en sus cargos y en el adelanto", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const pets = await world.ownCategory("Mascotas");
        const plain = await world.purchase(card.id, { description: "Sin" });
        assert.equal(plain.category, null);
        const purchase = await world.purchase(card.id, { category: pets });
        const id = String(purchase.id);
        assert.equal(purchase.category, pets);
        assert.equal((await world.get(world.ana, id)).body.category, pets);
        const listed = (await world.list(world.ana, card.id)).body.data as Body[];
        assert.deepEqual(new Set(listed.map((item) => item.category)), new Set([null, pets]));
        await world.chargeNext(id);
        assert.equal((await world.advance(world.ana, id, { count: 1 })).status, 200);
        assert.equal((await world.advance(world.ana, id, { amountInCents: 500 })).status, 200);
        assert.deepEqual(await world.texts(card.id), [
            `Adelanto de 1 mensualidad: Laptop|${pets}`,
            `Adelanto por monto: Laptop|${pets}`,
            `Cargo de mensualidad 1/6: Laptop|${pets}`,
            "Cargo de mensualidad 1/6: Sin|null",
            `Cargo de mensualidad 2/6: Laptop|${pets}`,
        ]);
    }));

void test("N102 R6: el recalculo por fecha de asiento crea los cargos con la categoria", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const purchase = await world.purchase(card.id, { category: "RENT", postedDate: "2026-12-30" });
        assert.deepEqual(await world.texts(card.id), []);
        await world.changed(String(purchase.id), "2026-12-20");
        assert.deepEqual(await world.texts(card.id), ["Cargo de mensualidad 1/6: Laptop|RENT"]);
    }));

void test("N102 R7: el alta y la simulacion rechazan una categoria desconocida, archivada o mal formada", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const gone = await world.ownCategory("Vieja");
        await world.purchase(card.id, { category: gone });
        const [first] = (await world.list(world.ana, card.id)).body.data as Body[];
        assert.equal((await world.cancel(world.ana, String(first.id))).status, 200);
        assert.equal((await world.archive(gone)).status, 204);
        const foreign = await world.ownCategory("Ajena", world.beto);
        const before = await world.money(card.id);
        for (const [category, status, reason] of [
            [randomUUID(), 422, "unknown_category"],
            [foreign, 422, "unknown_category"],
            [gone, 422, "category_archived"],
            ["COMIDA", 400, undefined],
        ] as const) {
            for (const reply of [
                await world.create(world.ana, card.id, { category }),
                await world.previewNew(world.ana, card.id, { category }),
            ]) {
                assert.equal(reply.status, status, `${category} ${JSON.stringify(reply.body)}`);
                assert.equal(errorsOf(reply.body)[0]?.field, "category");
                if (reason !== undefined) assert.equal(errorsOf(reply.body)[0]?.reason, reason);
            }
        }
        assert.deepEqual(await world.money(card.id), before);
    }));

void test("N102 R1, R4, R23: editar la descripcion la reescribe en cargos, adelantos y reembolso sin mover dinero", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const purchase = await world.purchase(card.id);
        const id = String(purchase.id);
        assert.equal((await world.advance(world.ana, id, { count: 1 })).status, 200);
        assert.equal((await world.advance(world.ana, id, { amountInCents: 500 })).status, 200);
        const money = await world.money(card.id);
        const stored = await world.texts(card.id);

        const simulated = await world.simulate(world.ana, id, { description: "  Portatil  " });
        assert.equal(simulated.status, 200);
        assert.deepEqual(await world.texts(card.id), stored);
        assert.equal((await world.get(world.ana, id)).body.description, "Laptop");

        const result = await world.edited(id, { description: "  Portatil  " });
        assert.deepEqual(result, simulated.body);
        assert.deepEqual(result, {
            purchase: (await world.get(world.ana, id)).body,
            changes: { adjusted: [], removed: [], created: [] },
            debts: [],
            debtExcessInCents: 0,
            cardDebtChangeInCents: 0,
            availableCreditInCents: 1_000_000 - money[0] - money[1],
            balanceInFavorInCents: 0,
            warnings: [],
        });
        assert.equal(result.purchase.description, "Portatil");
        assert.equal(result.purchase.monthlyPaymentInCents, 1_000);
        assert.deepEqual(await world.money(card.id), money);
        assert.deepEqual(await world.texts(card.id), [
            "Adelanto de 1 mensualidad: Portatil|null",
            "Adelanto por monto: Portatil|null",
            "Cargo de mensualidad 1/6: Portatil|null",
        ]);

        assert.equal((await world.cancel(world.ana, id)).status, 200);
        await world.edited(id, { description: "Mac", category: "UTILITIES" });
        assert.deepEqual(await world.texts(card.id), [
            "Adelanto de 1 mensualidad: Mac|UTILITIES",
            "Adelanto por monto: Mac|UTILITIES",
            "Cargo de mensualidad 1/6: Mac|UTILITIES",
            "Reembolso: Mac|null",
        ]);
    }));

void test("N102 R6, R7: cambiar la categoria alcanza cargos de cortes cerrados y repetir una archivada no se revalida", () =>
    withEditing(async (world, app) => {
        const card = await world.cycleCard();
        const pets = await world.ownCategory("Mascotas");
        const purchase = await world.purchase(card.id, { totalInstallments: 2, totalAmountInCents: 2_000 });
        const id = String(purchase.id);
        await world.chargeNext(id);
        assert.equal((await world.get(world.ana, id)).body.status, "SETTLED");
        const movementsOf = (category: string) =>
            app.call("GET", `/api/v1/cuentas/${card.id}/movimientos?category=${category}`, world.ana);
        assert.equal((await movementsOf(pets)).body.total, 0);

        await world.edited(id, { category: pets });
        assert.equal((await movementsOf(pets)).body.total, 2);
        const report = await app.call("GET", "/api/v1/reportes/mensual?mes=2026-12", world.ana);
        assert.equal(report.status, 200, JSON.stringify(report.body));
        assert.ok(JSON.stringify(report.body).includes(`"category":"${pets}","categoryName":"Mascotas"`));

        assert.equal((await world.archive(pets)).status, 204);
        await world.edited(id, { category: pets, description: "Otra" });
        assert.equal((await movementsOf(pets)).body.total, 2);
        await world.edited(id, { category: null });
        assert.equal((await world.get(world.ana, id)).body.category, null);
        assert.equal((await movementsOf(pets)).body.total, 0);
        const back = await world.edit(world.ana, id, { category: pets });
        assert.equal(back.status, 422);
        assert.equal(errorsOf(back.body)[0]?.reason, "category_archived");
        assert.equal((await world.simulate(world.ana, id, { category: pets })).status, 422);
    }));

void test("N102 R1, R23, R24: sin cambios o al simular no hay escrituras ni eventos; al editar queda el evento", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const purchase = await world.purchase(card.id, { category: "RENT" });
        const id = String(purchase.id);
        const before = await world.events();

        const same = await world.edited(id, { description: "Laptop", category: "RENT" });
        assert.deepEqual(same.changes, { adjusted: [], removed: [], created: [] });
        assert.equal((await world.simulate(world.ana, id, { description: "Mac" })).status, 200);
        assert.equal((await world.events()).length, before.length);

        await world.edited(id, { description: "Mac" });
        const [stored, ...rest] = (await world.events()).slice(before.length);
        assert.deepEqual(rest, []);
        assert.equal(stored.event.type, "installment_purchase.updated");
        assert.equal(stored.event.aggregateId, id);
        assert.equal(stored.event.actorId, world.ana.user.id);
        assert.deepEqual(stored.event.payload, {
            accountId: card.id,
            adjusted: [],
            removed: [],
            created: [],
            warnings: [],
        });
        assert.equal(stored.event.before?.description, "Laptop");
        assert.equal(stored.event.after?.description, "Mac");
        assert.equal(stored.event.after.category, "RENT");
    }));

void test("N102 R2: validacion por campo, permisos y aislamiento de la edicion y su simulacion", () =>
    withEditing(async (world) => {
        const card = await world.cycleCard();
        const purchase = await world.purchase(card.id);
        const id = String(purchase.id);
        const stored = await world.texts(card.id);
        for (const send of [world.edit, world.simulate]) {
            for (const [body, field] of [
                [{}, undefined],
                [{ description: "   " }, "description"],
                [{ description: "x".repeat(1_001) }, "description"],
                [{ description: "ok", category: "COMIDA" }, "category"],
                [{ monthlyPaymentInCents: 100 }, "monthlyPaymentInCents"],
                [{ description: "ok", accountId: card.id }, "accountId"],
                [{ description: "ok", postedDate: null }, "postedDate"],
            ] as const) {
                const reply = await send(world.ana, id, body);
                assert.equal(reply.status, 400, JSON.stringify(body));
                if (field !== undefined) assert.ok(errorsOf(reply.body).some((detail) => detail.field === field));
            }
            const change = { description: "Robada" };
            for (const who of [world.beto, world.admin]) assert.equal((await send(who, id, change)).status, 404);
            assert.equal((await send(world.ana, randomUUID(), change)).status, 404);
            assert.equal((await send(world.ana, "no-uuid", change)).status, 404);
            assert.equal((await send(world.lector, id, change)).status, 403);
            assert.equal((await send(undefined, id, change)).status, 401);
        }
        assert.deepEqual(await world.texts(card.id), stored);
    }));

void test("N102 R8: una compra activa impide archivar su categoria; una terminada la archiva sin borrarla", () =>
    withEditing(async (world, app) => {
        const card = await world.cycleCard();
        const pets = await world.ownCategory("Mascotas");
        const purchase = await world.purchase(card.id, { category: pets, postedDate: "2026-12-30" });
        const blocked = await world.archive(pets);
        assert.equal(blocked.status, 409);
        assert.equal(errorsOf(blocked.body)[0]?.reason, "category_in_use");
        assert.equal(errorsOf(blocked.body)[0]?.count, 1);

        assert.equal((await world.cancel(world.ana, String(purchase.id))).status, 200);
        assert.deepEqual(await world.charges(card.id), []);
        assert.equal((await world.archive(pets)).status, 204);
        const listed = await app.call("GET", CATEGORIES, world.ana);
        const items = (listed.body as unknown as { data: Body[] }).data;
        assert.equal(items.find((item) => item.id === pets)?.archived, true);
    }));
