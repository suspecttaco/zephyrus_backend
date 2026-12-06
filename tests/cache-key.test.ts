import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Expense } from "../src/domain/entities/expense.js";
import { ExpenseCategory } from "../src/domain/entities/expense-category.js";
import { SettlementPayment } from "../src/domain/entities/settlement-payment.js";
import { SettlementStatus } from "../src/domain/enums.js";
import { canonicalize, cacheKey, queryDigest } from "../src/infrastructure/cache/cache-key.js";
import { categoryPageCodec, expensePageCodec, settlementPageCodec } from "../src/infrastructure/cache/entity-codecs.js";
import { testFolio } from "./support/folio.js";

const GROUP = randomUUID();
const TOKEN = "r-0123456789abcdef01234567:0123456789abcdef01234567";

const EXPENSE_QUERY = {
    page: 2,
    limit: 25,
    groupId: GROUP,
    categoryId: randomUUID(),
    paidBy: randomUUID(),
    from: new Date("2026-11-01T00:00:00Z"),
    to: new Date("2026-11-30T23:59:59Z"),
    sortBy: "date",
    order: "desc",
};
const SETTLEMENT_QUERY = {
    page: 1,
    limit: 10,
    groupId: GROUP,
    fromUserId: randomUUID(),
    toUserId: randomUUID(),
    statuses: [SettlementStatus.NOTIFIED, SettlementStatus.CANCELLED],
    sortBy: "createdAt",
    order: "asc",
};
const CATEGORY_QUERY = { page: 1, limit: 50, sortBy: "name", order: "asc" };

void test("R3: el orden de las claves de la consulta no cambia la clave", () => {
    const shuffled = Object.fromEntries(Object.entries(EXPENSE_QUERY).reverse());
    assert.equal(
        cacheKey("expense", `exp:${GROUP}`, TOKEN, EXPENSE_QUERY),
        cacheKey("expense", `exp:${GROUP}`, TOKEN, shuffled),
    );
});

void test("R3: undefined se descarta y las fechas van en ISO UTC", () => {
    assert.equal(canonicalize({ a: undefined, b: 1 }), canonicalize({ b: 1 }));
    assert.equal(canonicalize({ d: new Date("2026-11-01T00:00:00Z") }), '{"d":"2026-11-01T00:00:00.000Z"}');
});

void test("R3: cada propiedad definida de la consulta afecta al digest", () => {
    const cases: [string, object][] = [
        ["expense", EXPENSE_QUERY],
        ["settlement", SETTLEMENT_QUERY],
        ["category", CATEGORY_QUERY],
    ];
    for (const [label, query] of cases) {
        const base = queryDigest(query);
        for (const [name, value] of Object.entries(query)) {
            if (name === "groupId") continue;
            let changed: unknown;
            if (typeof value === "number") changed = value + 1;
            else if (value instanceof Date) changed = new Date(value.getTime() + 1000);
            else if (Array.isArray(value)) changed = [...(value as unknown[]), "extra"];
            else changed = `${String(value)}-x`;
            assert.notEqual(queryDigest({ ...query, [name]: changed }), base, `${label}.${name}`);
        }
        assert.notEqual(queryDigest({ ...query, nuevoCampo: "x" }), base, `${label}.nuevoCampo`);
    }
});

void test("R3: el alcance y el token forman parte de la clave y el groupId no se repite en el digest", () => {
    const other = randomUUID();
    assert.notEqual(
        cacheKey("expense", `exp:${GROUP}`, TOKEN, EXPENSE_QUERY),
        cacheKey("expense", `exp:${other}`, TOKEN, { ...EXPENSE_QUERY, groupId: other }),
    );
    assert.notEqual(
        cacheKey("expense", `exp:${GROUP}`, TOKEN, EXPENSE_QUERY),
        cacheKey("expense", `exp:${GROUP}`, `${TOKEN}0`, EXPENSE_QUERY),
    );
    assert.equal(queryDigest(EXPENSE_QUERY), queryDigest({ ...EXPENSE_QUERY, groupId: other }));
});

void test("R3: la clave no contiene datos personales y es corta", () => {
    for (const [entity, scope, query] of [
        ["expense", `exp:${GROUP}`, EXPENSE_QUERY],
        ["settlement", `set:${GROUP}`, SETTLEMENT_QUERY],
        ["category", "cat", CATEGORY_QUERY],
    ] as const) {
        const key = cacheKey(entity, scope, TOKEN, query);
        assert.match(key, /^cache:v1:/);
        assert.ok(!key.includes("@"));
        assert.ok(key.length < 160, `${entity} ${String(key.length)}`);
        assert.ok(!key.includes(query.page === 1 ? "undefined" : "null"));
    }
});

void test("R3: tipos no serializables lanzan", () => {
    assert.throws(() => canonicalize({ f: () => 1 }));
    assert.throws(() => canonicalize({ n: Number.NaN }));
    assert.throws(() => canonicalize({ b: 1n }));
    assert.throws(() => canonicalize({ s: Symbol("x") }));
    assert.throws(() => canonicalize({ d: new Date("nope") }));
});

const NOW = new Date("2026-11-10T10:00:00.000Z");

void test("R4/R5: ida y vuelta de gastos con Money y fechas", () => {
    const expense = Expense.restore({
        id: randomUUID(),
        groupId: GROUP,
        folio: testFolio(),
        paidBy: randomUUID(),
        categoryId: randomUUID(),
        shoppingListId: randomUUID(),
        description: "Cena",
        notes: null,
        amount: Expense.create({
            id: "x",
            groupId: GROUP,
            folio: testFolio(),
            paidBy: "p",
            categoryId: "c",
            description: "d",
            amountInCents: 1234,
        }).amount,
        date: NOW,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
    });
    const decoded = expensePageCodec.decode(expensePageCodec.encode({ items: [expense], total: 7 }));
    assert.equal(decoded.total, 7);
    assert.notEqual(decoded.items[0], expense);
    assert.deepEqual(decoded.items[0].toProps(), expense.toProps());
    assert.equal(decoded.items[0].amount.amountInCents, 1234);
    assert.ok(decoded.items[0].date instanceof Date);
});

void test("una entrada de gastos guardada antes del folio falla al decodificarse en lugar de producir un gasto sin folio", () => {
    const expense = Expense.create({
        id: randomUUID(),
        groupId: GROUP,
        folio: 3,
        paidBy: randomUUID(),
        categoryId: randomUUID(),
        description: "Cena",
        amountInCents: 500,
    });
    const encoded = expensePageCodec.encode({ items: [expense], total: 1 });
    assert.equal(expensePageCodec.decode(encoded).items[0].folio, 3);
    const legacy = JSON.parse(encoded) as { items: Record<string, unknown>[] };
    delete legacy.items[0].folio;
    assert.throws(() => expensePageCodec.decode(JSON.stringify(legacy)), /invalid cache entry/);
});

void test("R19: el vinculo con la lista de compras viaja en la cache, nulo o no, y una entrada sin la llave no se decodifica", () => {
    const base = {
        id: randomUUID(),
        groupId: GROUP,
        folio: 4,
        paidBy: randomUUID(),
        categoryId: randomUUID(),
        description: "Cena",
        amountInCents: 500,
    };
    const unlinked = Expense.create(base);
    const listId = randomUUID();
    const linked = Expense.create({ ...base, id: randomUUID(), folio: 5, shoppingListId: listId });
    const decoded = expensePageCodec.decode(expensePageCodec.encode({ items: [unlinked, linked], total: 2 }));
    assert.deepEqual(
        decoded.items.map((item) => item.shoppingListId),
        [null, listId],
    );
    const legacy = JSON.parse(expensePageCodec.encode({ items: [linked], total: 1 })) as {
        items: Record<string, unknown>[];
    };
    delete legacy.items[0].shoppingListId;
    assert.throws(() => expensePageCodec.decode(JSON.stringify(legacy)), /invalid cache entry/);
});

void test("R4/R5: ida y vuelta de liquidaciones y categorías", () => {
    const settlement = SettlementPayment.create({
        id: randomUUID(),
        groupId: GROUP,
        fromUserId: randomUUID(),
        toUserId: randomUUID(),
        amountInCents: 900,
        notes: "pago",
    }).with({ paidAt: NOW, status: SettlementStatus.PAID_UNDER_REVIEW });
    const decoded = settlementPageCodec.decode(settlementPageCodec.encode({ items: [settlement], total: 1 }));
    assert.deepEqual(decoded.items[0].toProps(), settlement.toProps());

    const category = ExpenseCategory.create({ id: randomUUID(), name: "Comida" });
    const page = categoryPageCodec.decode(categoryPageCodec.encode({ items: [category], total: 1 }));
    assert.notEqual(page.items[0], category);
    assert.equal(page.items[0].name, "Comida");
    assert.deepEqual(page.items[0].createdAt, category.createdAt);
});

void test("R4: forma corrupta, versión desconocida y fecha inválida se rechazan", () => {
    const valid = JSON.parse(
        categoryPageCodec.encode({ items: [ExpenseCategory.create({ id: "c1", name: "A" })], total: 1 }),
    ) as { v: number; total: number; items: Record<string, unknown>[] };
    assert.throws(() => categoryPageCodec.decode("{no es json"));
    assert.throws(() => categoryPageCodec.decode(JSON.stringify({ ...valid, v: 2 })));
    assert.throws(() => categoryPageCodec.decode(JSON.stringify({ ...valid, total: "1" })));
    assert.throws(() => categoryPageCodec.decode(JSON.stringify({ ...valid, items: "x" })));
    assert.throws(() =>
        categoryPageCodec.decode(JSON.stringify({ ...valid, items: [{ ...valid.items[0], createdAt: "nope" }] })),
    );
    assert.throws(() => categoryPageCodec.decode(JSON.stringify({ ...valid, items: [{ id: 1 }] })));
    assert.throws(() => settlementPageCodec.decode(JSON.stringify({ v: 1, total: 1, items: [{ status: "X" }] })));
});

void test("R8: la búsqueda q de categorías entra en la clave y consultas distintas dan claves distintas", () => {
    const base = { page: 1, limit: 20, sortBy: "name", order: "asc" } as const;
    const key = (query: object) => cacheKey("category", "cat", TOKEN, query);
    assert.notEqual(key(base), key({ ...base, q: "ali" }));
    assert.notEqual(key({ ...base, q: "ali" }), key({ ...base, q: "alim" }));
    assert.equal(key({ ...base, q: "ali" }), key({ q: "ali", order: "asc", sortBy: "name", limit: 20, page: 1 }));
    assert.equal(key(base), key({ ...base, q: undefined }));
});
