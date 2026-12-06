import { test } from "node:test";
import assert from "node:assert/strict";
import { UniqueConstraintViolationError } from "../src/domain/errors.js";
import type { IExpenseRepository } from "../src/domain/repositories/expense-repository.js";
import { rows, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const group = await app.seedGroup(ana.user);
    const categoryId = await app.firstCategoryId();
    const body = (groupId = group.id, owner: Actor = ana): Body => ({
        groupId,
        categoryId,
        description: "Super",
        amountInCents: 1000,
        split: [{ userId: owner.user.id, amountInCents: 1000 }],
    });
    const split = (): Body => ({
        groupId: group.id,
        categoryId,
        description: "Reparto",
        amountInCents: 1000,
        splitType: "equal",
        participants: [{ userId: ana.user.id }],
    });
    return { ana, group, body, split };
}

const folios = (listed: { body: Body }): unknown[] => rows(listed.body).map((row) => row.folio);

void test("tres altas dan GAS-000001, GAS-000002 y GAS-000003, visibles en el alta, el detalle y el listado", async () => {
    await withEntities(async (app) => {
        const { ana, group, body } = await household(app);
        const created = [];
        for (let index = 0; index < 3; index += 1) {
            const reply = await app.call("POST", "/api/v1/gastos", ana, body());
            assert.equal(reply.status, 201);
            created.push(reply.body);
        }
        assert.deepEqual(
            created.map((expense) => expense.folio),
            ["GAS-000001", "GAS-000002", "GAS-000003"],
        );
        const detail = await app.call("GET", `/api/v1/gastos/${String(created[1].id)}`, ana);
        assert.equal(detail.body.folio, "GAS-000002");
        const listed = await app.call("GET", `/api/v1/gastos?grupo=${group.id}&sortBy=createdAt&order=asc`, ana);
        assert.deepEqual(folios(listed), ["GAS-000001", "GAS-000002", "GAS-000003"]);
    });
});

void test("borrar el último gasto no devuelve su folio: el siguiente alta recibe el 4", async () => {
    await withEntities(async (app) => {
        const { ana, body } = await household(app);
        const ids: string[] = [];
        for (let index = 0; index < 3; index += 1) {
            ids.push(String((await app.call("POST", "/api/v1/gastos", ana, body())).body.id));
        }
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${ids[2]}`, ana)).status, 204);
        const next = await app.call("POST", "/api/v1/expenses", ana, body());
        assert.equal(next.body.folio, "GAS-000004");
    });
});

void test("los cuatro caminos de alta comparten una sola numeración", async () => {
    await withEntities(async (app) => {
        const { ana, body, split } = await household(app);
        const replies = [
            await app.call("POST", "/api/v1/gastos", ana, body()),
            await app.call("POST", "/api/v1/expenses", ana, body()),
            await app.call("POST", "/api/v1/gastos/repartir", ana, split()),
            await app.call("POST", "/api/v1/expenses/split", ana, split()),
        ];
        assert.deepEqual(
            replies.map((reply) => [reply.status, reply.body.folio]),
            [
                [201, "GAS-000001"],
                [201, "GAS-000002"],
                [201, "GAS-000003"],
                [201, "GAS-000004"],
            ],
        );
    });
});

void test("dos hogares numeran de forma independiente", async () => {
    await withEntities(async (app) => {
        const first = await household(app);
        const second = await household(app);
        await app.call("POST", "/api/v1/gastos", first.ana, first.body());
        await app.call("POST", "/api/v1/gastos", first.ana, first.body());
        const other = await app.call("POST", "/api/v1/gastos", second.ana, second.body());
        assert.equal(other.body.folio, "GAS-000001");
        const again = await app.call("POST", "/api/v1/gastos", first.ana, first.body());
        assert.equal(again.body.folio, "GAS-000003");
    });
});

void test("PATCH no acepta folio y una edición válida lo conserva", async () => {
    await withEntities(async (app) => {
        const { ana, body } = await household(app);
        await app.call("POST", "/api/v1/gastos", ana, body());
        const created = await app.call("POST", "/api/v1/gastos", ana, body());
        const path = `/api/v1/gastos/${String(created.body.id)}`;
        const rejected = await app.call("PATCH", path, ana, { folio: "GAS-000009" });
        assert.equal(rejected.status, 400);
        const details = (rejected.body.error as { details: { field: string; message: string }[] }).details;
        assert.ok(details.some((detail) => detail.field === "folio" && detail.message === "Unknown field."));
        const edited = await app.call("PATCH", path, ana, { description: "Editado", amountInCents: 1000 });
        assert.equal(edited.status, 200);
        assert.equal(edited.body.folio, "GAS-000002");
        assert.equal((await app.call("GET", path, ana)).body.folio, "GAS-000002");
    });
});

void test("una colisión de folio es un 409 sin SQL ni nombre de restricción y no deja rastro", async () => {
    let collide = false;
    await withEntities(
        async (app) => {
            const { ana, group, body } = await household(app);
            collide = true;
            const reply = await app.call("POST", "/api/v1/gastos", ana, body());
            collide = false;
            assert.equal(reply.status, 409);
            assert.equal((reply.body.error as Body).code, "conflict");
            assert.doesNotMatch(JSON.stringify(reply.body), /ux_gastos|duplicate|constraint/i);
            const listed = await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana);
            assert.deepEqual(rows(listed.body), []);
            assert.equal((await app.call("POST", "/api/v1/gastos", ana, body())).body.folio, "GAS-000001");
        },
        (repos) => ({
            expenseRepository: new Proxy<IExpenseRepository>(repos.expenseRepository, {
                get(target, property) {
                    const value: unknown = Reflect.get(target, property, target);
                    if (typeof value !== "function") return value;
                    const bound = (value as (...args: unknown[]) => unknown).bind(target);
                    return property === "save" && collide
                        ? () => Promise.reject(new UniqueConstraintViolationError("ux_gastos_grupo_folio"))
                        : bound;
                },
            }),
        }),
    );
});
