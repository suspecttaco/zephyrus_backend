/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument -- el documento OpenAPI es JSON dinámico */
import assert from "node:assert/strict";
import { test } from "node:test";
import { GroupRole } from "../src/domain/enums.js";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { splitExpenseSchema } from "../src/presentation/schemas/expense-schemas.js";
import { rows, withEntities } from "./support/entities-support.js";

type Json = Record<string, any>;

const doc = buildOpenApiDocument() as unknown as Json;
const required = (name: string): string[] => [...(doc.components.schemas[name].required as string[])].sort();
const statuses = (operation: Json): string[] =>
    Object.keys(operation.responses)
        .filter((code) => code !== "default")
        .sort();
const keys = (value: unknown): string[] => Object.keys(value as Json).sort();

void test("R15: las tres operaciones declaran los codigos reales y la advertencia de D5", () => {
    const split = doc.paths["/gastos/repartir"].post;
    assert.equal(split.operationId, "splitExpense");
    assert.deepEqual(statuses(split), ["200", "201", "400", "401", "403", "405", "409", "413", "415", "422"]);
    assert.equal(split.responses["201"].content["application/json"].schema.$ref, "#/components/schemas/Expense");

    const balances = doc.paths["/grupos/{id}/balances"].get;
    const debts = doc.paths["/grupos/{id}/deudas"].get;
    assert.equal(balances.operationId, "getGroupNetBalances");
    assert.equal(debts.operationId, "getGroupDebts");
    for (const operation of [balances, debts]) {
        assert.deepEqual(statuses(operation), ["200", "400", "401", "403", "404", "405"]);
    }
    assert.equal(
        balances.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/GroupNetBalances",
    );
    assert.equal(debts.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/GroupDebts");
    assert.match(debts.description, /409/);
    assert.match(debts.description, /no crea liquidaciones/);
});

void test("R15: SplitExpenseRequest es un oneOf por splitType con discriminador y cuerpo estricto", () => {
    const schema = doc.components.schemas.SplitExpenseRequest;
    assert.equal(schema.discriminator.propertyName, "splitType");
    assert.equal(schema.oneOf.length, 4);
    const byType: Record<string, Json> = {};
    for (const variant of schema.oneOf as Json[]) {
        assert.equal(variant.additionalProperties, false);
        assert.deepEqual(variant.properties.splitType.enum.length, 1);
        byType[variant.properties.splitType.enum[0]] = variant;
    }
    assert.deepEqual(Object.keys(byType).sort(), ["equal", "exact", "percentage", "shares"]);
    const entry = (type: string): string[] => keys(byType[type].properties.participants.items.properties);
    assert.deepEqual(entry("equal"), ["userId"]);
    assert.deepEqual(entry("percentage"), ["basisPoints", "userId"]);
    assert.deepEqual(entry("shares"), ["shares", "userId"]);
    assert.deepEqual(entry("exact"), ["amountInCents", "userId"]);
    assert.equal(byType.percentage.properties.participants.items.properties.basisPoints.maximum, 10_000);
    assert.equal(byType.shares.properties.participants.items.properties.shares.maximum, 1000);
    assert.equal(byType.equal.properties.participants.maxItems, 200);
});

void test("R15: el esquema de validacion acepta los cuatro tipos que describe el documento", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const common = { groupId: id, categoryId: id, description: "x", amountInCents: 100 };
    const bodies = [
        { ...common, splitType: "equal", participants: [{ userId: id }] },
        { ...common, splitType: "percentage", participants: [{ userId: id, basisPoints: 10_000 }] },
        { ...common, splitType: "shares", participants: [{ userId: id, shares: 3 }] },
        { ...common, splitType: "exact", participants: [{ userId: id, amountInCents: 100 }] },
    ];
    for (const body of bodies) assert.equal(splitExpenseSchema.safeParse(body).success, true, body.splitType);
    assert.equal(splitExpenseSchema.safeParse({ ...bodies[0], splitType: "other" }).success, false);
});

void test("R15: las respuestas reales traen las claves que declara el documento", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
        const created = await app.call("POST", "/api/v1/gastos/repartir", ana, {
            groupId: group.id,
            categoryId: await app.firstCategoryId(),
            description: "Cena",
            amountInCents: 100,
            splitType: "equal",
            participants: [{ userId: ana.user.id }, { userId: beto.user.id }],
        });
        assert.equal(created.status, 201);
        assert.deepEqual(keys(created.body), required("Expense"));
        assert.deepEqual(keys((created.body.participations as unknown[])[0]), required("Participation"));

        const balances = await app.call("GET", `/api/v1/grupos/${group.id}/balances`, ana);
        assert.deepEqual(keys(balances.body), required("GroupNetBalances"));
        const netItem = doc.components.schemas.GroupNetBalances.properties.data.items;
        assert.deepEqual(keys(rows(balances.body)[0]), [...netItem.required].sort());

        const debts = await app.call("GET", `/api/v1/grupos/${group.id}/deudas`, ana);
        assert.deepEqual(keys(debts.body), required("GroupDebts"));
        const debtItem = doc.components.schemas.GroupDebts.properties.data.items;
        assert.deepEqual(keys(rows(debts.body)[0]), [...debtItem.required].sort());
    });
});
