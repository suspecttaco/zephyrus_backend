import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseBody, parseQuery } from "../src/presentation/request-validation.js";
import { categoryBodySchema, categoryListQuerySchema } from "../src/presentation/schemas/category-schemas.js";
import {
    createExpenseSchema,
    expenseListQuerySchema,
    updateExpenseSchema,
} from "../src/presentation/schemas/expense-schemas.js";
import {
    addMemberSchema,
    createGroupSchema,
    groupListQuerySchema,
    updateGroupSchema,
    updateMemberSchema,
} from "../src/presentation/schemas/group-schemas.js";
import {
    createParticipationSchema,
    participationListQuerySchema,
    updateParticipationSchema,
} from "../src/presentation/schemas/participation-schemas.js";
import {
    createSettlementSchema,
    settlementListQuerySchema,
    updateSettlementSchema,
} from "../src/presentation/schemas/settlement-schemas.js";
import { createUserSchema, updateUserSchema } from "../src/presentation/schemas/user-crud-schemas.js";

const id = randomUUID();
const split = [{ userId: randomUUID(), amountInCents: 500 }];
const expense = { groupId: id, categoryId: id, description: "Súper", amountInCents: 500, split };

function invalid(parse: typeof parseBody, schema: ZodType, input: unknown): RequestValidationError {
    try {
        parse(schema, input);
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return error;
    }
    throw new assert.AssertionError({ message: `se esperaba un error para ${JSON.stringify(input)}` });
}

interface Case {
    name: string;
    schema: ZodType;
    valid: unknown[];
    invalid: unknown[];
}

const BODY_CASES: Case[] = [
    {
        name: "hogar nuevo",
        schema: createGroupSchema,
        valid: [{ name: "Casa" }, { name: " Casa ", description: null }, { name: "x".repeat(200), description: "d" }],
        invalid: [
            {},
            { name: "  " },
            { name: "x".repeat(201) },
            { name: "a", description: "" },
            { name: "a", description: "x".repeat(1001) },
            { name: "a", z: 1 },
            { name: 1 },
            null,
            [],
        ],
    },
    {
        name: "edición de hogar",
        schema: updateGroupSchema,
        valid: [{ name: "B" }, { description: null }],
        invalid: [{}, { name: "" }, { id }, { name: "B", extra: 1 }],
    },
    {
        name: "alta de miembro",
        schema: addMemberSchema,
        valid: [{ userId: id }, { userId: id, role: "READER" }, { email: " Ana@Example.com " }],
        invalid: [
            {},
            { userId: "1" },
            { userId: id, role: "ADMIN" },
            { userId: id, extra: 1 },
            { userId: id, email: "ana@example.com" },
            { email: "x" },
            { role: "READER" },
        ],
    },
    {
        name: "cambio de rol de miembro",
        schema: updateMemberSchema,
        valid: [{ role: "MEMBER" }],
        invalid: [{}, { role: "x" }, { role: "MEMBER", userId: id }],
    },
    {
        name: "categoría",
        schema: categoryBodySchema,
        valid: [{ name: "Viajes" }],
        invalid: [{}, { name: "" }, { name: "x".repeat(201) }, { name: "a", y: 1 }],
    },
    {
        name: "usuario nuevo",
        schema: createUserSchema,
        valid: [
            { email: "a@example.com", password: "clave-segura-1", name: "Ana" },
            { email: "a@example.com", password: "clave-segura-1", name: "Ana", role: "READER" },
        ],
        invalid: [
            {},
            { email: "a@example.com", password: "clave-segura-1", name: "Ana", role: "ROOT" },
            { email: "a@example.com", password: "corta", name: "Ana" },
            { email: "x", password: "clave-segura-1", name: "Ana" },
        ],
    },
    {
        name: "edición de usuario",
        schema: updateUserSchema,
        valid: [{ name: "Ana" }, { email: "a@example.com" }],
        invalid: [{}, { role: "READER" }, { password: "clave-segura-1" }, { name: "" }],
    },
    {
        name: "gasto nuevo",
        schema: createExpenseSchema,
        valid: [
            expense,
            { ...expense, notes: null, date: "2026-11-01T10:00:00-06:00", paidBy: id },
            { ...expense, amountInCents: Number.MAX_SAFE_INTEGER },
        ],
        invalid: [
            {},
            { ...expense, amountInCents: 0 },
            { ...expense, amountInCents: -1 },
            { ...expense, amountInCents: 1.5 },
            { ...expense, amountInCents: Number.MAX_SAFE_INTEGER + 1 },
            { ...expense, description: "" },
            { ...expense, notes: "" },
            { ...expense, date: "2026-11-01" },
            { ...expense, date: "2026-11-01T10:00:00" },
            { ...expense, groupId: "1" },
            { ...expense, categoryId: undefined },
            { ...expense, split: [] },
            { ...expense, split: [...split, ...split] },
            { ...expense, split: Array.from({ length: 201 }, () => ({ userId: randomUUID(), amountInCents: 1 })) },
            { ...expense, split: [{ userId: id }] },
            { ...expense, split: [{ ...split[0], extra: 1 }] },
            { ...expense, extra: true },
        ],
    },
    {
        name: "edición de gasto",
        schema: updateExpenseSchema,
        valid: [{ description: "x" }, { notes: null }, { split }, { date: "2026-11-01T10:00:00Z" }],
        invalid: [{}, { paidBy: id }, { groupId: id }, { split: [] }, { amountInCents: 0 }],
    },
    {
        name: "participación nueva",
        schema: createParticipationSchema,
        valid: [{ expenseId: id, userId: id, amountInCents: 1 }],
        invalid: [
            {},
            { expenseId: id, userId: id },
            { expenseId: id, userId: id, amountInCents: 0 },
            { expenseId: "x", userId: id, amountInCents: 1 },
        ],
    },
    {
        name: "edición de participación",
        schema: updateParticipationSchema,
        valid: [{ amountInCents: 5 }],
        invalid: [{}, { amountInCents: 0 }, { amountInCents: 5, userId: id }],
    },
    {
        name: "liquidación nueva",
        schema: createSettlementSchema,
        valid: [
            { groupId: id, fromUserId: id, toUserId: id, amountInCents: 5 },
            { groupId: id, fromUserId: id, toUserId: id, amountInCents: 5, notes: "n" },
        ],
        invalid: [
            {},
            { groupId: id, fromUserId: id, toUserId: id, amountInCents: 5, status: "NOTIFIED" },
            { groupId: id, fromUserId: id, amountInCents: 5 },
            { groupId: id, fromUserId: id, toUserId: id, amountInCents: 0 },
        ],
    },
    {
        name: "edición de liquidación",
        schema: updateSettlementSchema,
        valid: [{ notes: "x" }, { notes: null }, { amountInCents: 7 }],
        invalid: [
            {},
            { status: "NOTIFIED" },
            { paidAt: "2026-11-01T00:00:00Z" },
            { verifiedAt: "2026-11-01T00:00:00Z" },
        ],
    },
];

for (const scenario of BODY_CASES) {
    void test(`esquema de ${scenario.name}: acepta lo válido y rechaza con 400 cada violación`, () => {
        for (const input of scenario.valid)
            assert.doesNotThrow(() => parseBody(scenario.schema, input), JSON.stringify(input));
        for (const input of scenario.invalid) {
            const error = invalid(parseBody, scenario.schema, input);
            assert.ok(error.details.length > 0);
            assert.equal(error.source, "body");
        }
    });
}

void test("las listas normalizan identificadores a minúsculas y las fechas a Date", () => {
    const upper = id.toUpperCase();
    const parsed = parseBody(createExpenseSchema, { ...expense, groupId: upper, date: "2026-11-01T10:00:00Z" });
    assert.equal(parsed.groupId, id);
    assert.ok(parsed.date instanceof Date);
    assert.equal(parsed.date.toISOString(), "2026-11-01T10:00:00.000Z");
});

void test("el detalle de los errores de un gasto señala el campo y no repite valores", () => {
    const error = invalid(parseBody, createExpenseSchema, {
        ...expense,
        amountInCents: 0,
        extra: 1,
        split: [...split, ...split],
    });
    const fields = error.details.map((detail) => detail.field);
    assert.ok(fields.includes("amountInCents"));
    assert.ok(fields.includes("extra"));
    assert.ok(fields.includes("split"));
    assert.ok(error.details.every((detail) => !detail.message.includes(id)));
    assert.equal(error.details.find((detail) => detail.field === "split")?.message, "Each user may appear only once.");
    const empty = invalid(parseBody, updateGroupSchema, {});
    assert.deepEqual(empty.details, [{ field: "body", message: "At least one field is required." }]);
});

const QUERY_CASES: Case[] = [
    {
        name: "listado de hogares y categorías",
        schema: groupListQuerySchema,
        valid: [{}, { page: "2", limit: "100" }],
        invalid: [
            { page: "0" },
            { limit: "101" },
            { page: "x" },
            { page: ["1", "2"] },
            { page: " 1" },
            { sort: "x" },
            { page: "10001" },
        ],
    },
    {
        name: "listado de categorías",
        schema: categoryListQuerySchema,
        valid: [{}],
        invalid: [{ limit: "0" }, { extra: "1" }],
    },
    {
        name: "listado de gastos",
        schema: expenseListQuerySchema,
        valid: [
            { grupo: id },
            { grupo: id, categoria: id, from: "2026-10-01T00:00:00Z", to: "2026-11-01T00:00:00+00:00" },
        ],
        invalid: [
            {},
            { grupo: "1" },
            { groupId: id },
            { grupo: id, from: "ayer" },
            { grupo: id, to: "2026-10-01" },
            { grupo: id, mes: "13" },
        ],
    },
    {
        name: "listado de participaciones",
        schema: participationListQuerySchema,
        valid: [{ expenseId: id }],
        invalid: [{}, { expenseId: "x" }, { expenseId: id, userId: id }],
    },
    {
        name: "listado de liquidaciones",
        schema: settlementListQuerySchema,
        valid: [{ grupo: id }, { grupo: id, fromUserId: id, toUserId: id, status: "NOTIFIED" }],
        invalid: [{}, { grupo: id, status: "PAGADA" }, { grupo: id, fromUserId: "1" }, { grupo: id, extra: "1" }],
    },
];

for (const scenario of QUERY_CASES) {
    void test(`esquema de ${scenario.name}: acepta lo válido y rechaza cada violación`, () => {
        for (const input of scenario.valid)
            assert.doesNotThrow(() => parseQuery(scenario.schema, input), JSON.stringify(input));
        for (const input of scenario.invalid) {
            const error = invalid(parseQuery, scenario.schema, input);
            assert.equal(error.source, "query");
        }
    });
}

void test("los listados aplican página 1 y límite 20 por omisión", () => {
    assert.deepEqual(parseQuery(groupListQuerySchema, {}), { page: 1, limit: 20, sortBy: "createdAt", order: "asc" });
    assert.deepEqual(parseQuery(settlementListQuerySchema, { grupo: id }), {
        page: 1,
        limit: 20,
        grupo: id,
        sortBy: "createdAt",
        order: "asc",
    });
});
