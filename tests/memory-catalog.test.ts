import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_CATALOG_CREATED_AT, BASE_EXPENSE_CATEGORIES } from "../src/domain/expense-category-catalog.js";
import { ExpenseCategory } from "../src/domain/entities/expense-category.js";
import { UniqueConstraintViolationError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

void test("por defecto la memoria trae las siete categorías base con ids, nombres y fecha fijos", async () => {
    const { expenseCategoryRepository } = createMemoryRepositories();
    const page = await expenseCategoryRepository.list({ page: 1, limit: 50 });
    assert.equal(page.total, 7);
    assert.deepEqual(
        page.items.map((category) => ({ id: category.id, name: category.name })),
        BASE_EXPENSE_CATEGORIES,
    );
    for (const category of page.items) {
        assert.equal(category.createdAt.getTime(), BASE_CATALOG_CREATED_AT.getTime());
        assert.equal(category.updatedAt.getTime(), BASE_CATALOG_CREATED_AT.getTime());
    }
});

void test("seedCatalog en falso deja el catálogo vacío", async () => {
    const { expenseCategoryRepository } = createMemoryRepositories({ seedCatalog: false });
    assert.deepEqual(await expenseCategoryRepository.list({ page: 1, limit: 50 }), { items: [], total: 0 });
});

void test("el catálogo base rechaza una categoría que solo cambia mayúsculas", async () => {
    const { expenseCategoryRepository } = createMemoryRepositories();
    await assert.rejects(
        expenseCategoryRepository.save(ExpenseCategory.create({ id: crypto.randomUUID(), name: "RENTA" })),
        UniqueConstraintViolationError,
    );
});

void test("un fallo dentro de la unidad de trabajo restaura el catálogo y las demás colecciones", async () => {
    const repos = createMemoryRepositories();
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.expenseCategoryRepository.delete(BASE_EXPENSE_CATEGORIES[0].id);
            await repos.expenseCategoryRepository.save(
                ExpenseCategory.create({ id: crypto.randomUUID(), name: "Nueva" }),
            );
            throw new Error("boom");
        }),
    );
    const page = await repos.expenseCategoryRepository.list({ page: 1, limit: 50 });
    assert.deepEqual(
        page.items.map((category) => category.name),
        BASE_EXPENSE_CATEGORIES.map((category) => category.name),
    );
});
