import { test } from "node:test";
import assert from "node:assert/strict";
import {
    activeCategoryCount,
    categoryName,
    categoryNameKey,
    householdBaseCategories,
    MAX_ACTIVE_CATEGORIES,
    MAX_OWN_CATEGORY_ROWS,
    PERSONAL_BASE_CATEGORIES,
    resolveCategoryList,
    type OwnCategory,
} from "../src/domain/category-list.js";
import { FieldValidationError } from "../src/domain/errors.js";
import { BASE_EXPENSE_CATEGORIES, OTHERS_CATEGORY_ID } from "../src/domain/expense-category-catalog.js";

const AT = new Date("2026-12-29T00:00:00.000Z");
const row = (fields: Partial<OwnCategory>): OwnCategory => ({
    id: "own",
    userId: null,
    groupId: "g",
    base: null,
    name: null,
    archivedAt: null,
    createdAt: AT,
    updatedAt: AT,
    ...fields,
});

void test("N101 R3: sin cambios la lista es la de hoy, con sus ids, nombres y orden", () => {
    assert.deepEqual(
        resolveCategoryList(PERSONAL_BASE_CATEGORIES, []).map((item) => [item.id, item.name]),
        [
            ["GROCERIES", "Supermercado"],
            ["RENT", "Renta"],
            ["TRANSPORT", "Transporte"],
            ["UTILITIES", "Servicios"],
            ["ENTERTAINMENT", "Entretenimiento"],
            ["OTHER", "Otro"],
        ],
    );
    const household = resolveCategoryList(householdBaseCategories(BASE_EXPENSE_CATEGORIES), []);
    assert.deepEqual(
        household.map(({ id, name }) => ({ id, name })),
        BASE_EXPENSE_CATEGORIES,
    );
    assert.ok(household.every((item) => item.base && !item.archived));
    assert.deepEqual(
        household.filter((item) => item.protected).map((item) => item.id),
        [OTHERS_CATEGORY_ID],
    );
});

void test("N101 R5, R12: el cambio sobre una predeterminada conserva el id; la protegida nunca queda archivada", () => {
    const bases = householdBaseCategories(BASE_EXPENSE_CATEGORIES);
    const [food, rent] = BASE_EXPENSE_CATEGORIES;
    const items = resolveCategoryList(bases, [
        row({ id: "a", base: food.id, name: "Comida" }),
        row({ id: "b", base: rent.id, archivedAt: AT }),
        row({ id: "c", base: OTHERS_CATEGORY_ID, name: "Varios", archivedAt: AT }),
        row({ id: "mine", name: "Mascotas" }),
    ]);
    assert.deepEqual([items[0].id, items[0].name, items[0].archived], [food.id, "Comida", false]);
    assert.deepEqual([items[1].name, items[1].archived], ["Renta", true]);
    const others = items.find((item) => item.id === OTHERS_CATEGORY_ID);
    assert.deepEqual([others?.name, others?.archived], ["Varios", false]);
    assert.deepEqual(items.at(-1), {
        id: "mine",
        name: "Mascotas",
        base: false,
        protected: false,
        archived: false,
    });
    assert.equal(activeCategoryCount(items), 7);
});

void test("N101 R7, R8, R10: topes y nombres de 1 a 40 caracteres, iguales sin mayúsculas ni acentos pero no la ñ", () => {
    assert.deepEqual([MAX_ACTIVE_CATEGORIES, MAX_OWN_CATEGORY_ROWS], [15, 100]);
    assert.equal(categoryName("  Mascotas  "), "Mascotas");
    assert.equal(categoryName("x".repeat(40)).length, 40);
    for (const invalid of ["", "   ", "x".repeat(41)]) assert.throws(() => categoryName(invalid), FieldValidationError);
    assert.equal(categoryNameKey("Educación"), categoryNameKey("EDUCACION"));
    assert.notEqual(categoryNameKey("Año"), categoryNameKey("Ano"));
});
