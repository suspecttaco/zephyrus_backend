import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseBody, parseSearchQuery } from "../src/presentation/request-validation.js";
import {
    collectHouseholdDebtSchema,
    createHouseholdDebtSchema,
    disputeHouseholdDebtSchema,
    emptyHouseholdDebtActionSchema,
    householdDebtCollectionListQuerySchema,
    householdDebtListQuerySchema,
    householdDebtSummaryQuerySchema,
    resolveHouseholdDebtDisputeSchema,
} from "../src/presentation/schemas/household-debt-schemas.js";

const UUID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function fieldsOf(run: () => unknown): string[] {
    try {
        run();
    } catch (error) {
        assert.ok(error instanceof RequestValidationError);
        return [...new Set(error.details.map((detail) => detail.field))].sort();
    }
    return assert.fail("la validacion debia fallar");
}

const newExpense = { type: "NEW_EXPENSE", categoryId: UUID, description: "Super", spentInCents: 900 };
const valid = (overrides: Record<string, unknown> = {}) => ({
    groupId: UUID,
    debtorId: OTHER,
    concept: "  Super  ",
    amountInCents: 300,
    source: newExpense,
    ...overrides,
});

void test("R3: el alta recorta el concepto y acepta las dos fuentes", () => {
    assert.equal(parseBody(createHouseholdDebtSchema, valid()).concept, "Super");
    const existing = parseBody(createHouseholdDebtSchema, valid({ source: { type: "EXPENSE", expenseId: UUID } }));
    assert.deepEqual(existing.source, { type: "EXPENSE", expenseId: UUID });
    const withOptional = parseBody(
        createHouseholdDebtSchema,
        valid({ notes: " nota ", source: { ...newExpense, paidBy: UUID, date: "2026-11-05T12:00:00Z" } }),
    );
    assert.equal(withOptional.notes, "nota");
});

void test("R3: cada campo invalido del alta se nombra en el error", () => {
    const cases: [Record<string, unknown>, string[]][] = [
        [{ amountInCents: 0 }, ["amountInCents"]],
        [{ amountInCents: 1.5 }, ["amountInCents"]],
        [{ amountInCents: Number.MAX_SAFE_INTEGER + 1 }, ["amountInCents"]],
        [{ concept: "" }, ["concept"]],
        [{ concept: "x".repeat(201) }, ["concept"]],
        [{ notes: "x".repeat(501) }, ["notes"]],
        [{ groupId: "no" }, ["groupId"]],
        [{ debtorId: 3 }, ["debtorId"]],
        [{ extra: 1 }, ["extra"]],
    ];
    for (const [override, fields] of cases) {
        assert.deepEqual(
            fieldsOf(() => parseBody(createHouseholdDebtSchema, valid(override))),
            fields,
            JSON.stringify(override),
        );
    }
    const missing = fieldsOf(() => parseBody(createHouseholdDebtSchema, {}));
    assert.deepEqual(missing, ["amountInCents", "concept", "debtorId", "groupId", "source"]);
});

void test("R3: la fuente es una union discriminada estricta por type", () => {
    for (const source of [
        { type: "OTRA" },
        { type: "EXPENSE" },
        { type: "EXPENSE", expenseId: "x" },
        { type: "EXPENSE", expenseId: UUID, extra: 1 },
        { type: "NEW_EXPENSE", categoryId: UUID, description: "x" },
        { ...newExpense, spentInCents: 0 },
        { ...newExpense, description: "" },
        { ...newExpense, categoryId: "x" },
    ]) {
        assert.ok(
            fieldsOf(() => parseBody(createHouseholdDebtSchema, valid({ source }))).length > 0,
            JSON.stringify(source),
        );
    }
});

void test("R3: cobro, disputa, resolucion y acciones vacias son estrictos", () => {
    assert.deepEqual(parseBody(collectHouseholdDebtSchema, { amountInCents: 5 }), { amountInCents: 5 });
    assert.deepEqual(
        fieldsOf(() => parseBody(collectHouseholdDebtSchema, { amountInCents: 0 })),
        ["amountInCents"],
    );
    assert.deepEqual(
        fieldsOf(() => parseBody(collectHouseholdDebtSchema, { amountInCents: 5, accountId: UUID })),
        ["accountId"],
    );
    assert.equal(parseBody(disputeHouseholdDebtSchema, { reason: "  no  " }).reason, "no");
    for (const reason of ["", "   ", "x".repeat(501), 3]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(disputeHouseholdDebtSchema, { reason })),
            ["reason"],
        );
    }
    assert.deepEqual(parseBody(resolveHouseholdDebtDisputeSchema, { action: "CANCEL" }), { action: "CANCEL" });
    for (const body of [{}, { action: "OTHER" }, { action: "keep" }]) {
        assert.deepEqual(
            fieldsOf(() => parseBody(resolveHouseholdDebtDisputeSchema, body)),
            ["action"],
        );
    }
    assert.deepEqual(parseBody(emptyHouseholdDebtActionSchema, {}), {});
    assert.deepEqual(
        fieldsOf(() => parseBody(emptyHouseholdDebtActionSchema, { x: 1 })),
        ["x"],
    );
});

void test("R7: la consulta exige grupo, normaliza filtros y rechaza rangos invertidos o parametros desconocidos", () => {
    const parsed = parseSearchQuery(householdDebtListQuerySchema, {
        grupo: UUID,
        estado: "DISPUTED",
        rol: "deudor",
        deudorId: OTHER,
        acreedorId: UUID,
        gastoId: OTHER,
        desde: "2026-11-01",
        hasta: "2026-11-30",
        sortBy: "remainingInCents",
        order: "asc",
        page: "2",
        limit: "5",
    });
    assert.deepEqual(
        [parsed.estado, parsed.rol, parsed.sortBy, parsed.order, parsed.page, parsed.limit],
        ["DISPUTED", "deudor", "remainingInCents", "asc", 2, 5],
    );
    assert.equal(parsed.desde?.toISOString(), "2026-11-01T00:00:00.000Z");
    const defaults = parseSearchQuery(householdDebtListQuerySchema, { grupo: UUID });
    assert.deepEqual([defaults.sortBy, defaults.order], ["createdAt", "desc"]);
    for (const query of [
        {},
        { grupo: "x" },
        { grupo: UUID, estado: "OTRO" },
        { grupo: UUID, rol: "gestor" },
        { grupo: UUID, sortBy: "concept" },
        { grupo: UUID, desde: "2026-12-01", hasta: "2026-11-01" },
        { grupo: UUID, desde: "01/12/2026" },
        { grupo: UUID, extra: "1" },
        { grupo: UUID, limit: "0" },
    ]) {
        assert.ok(fieldsOf(() => parseSearchQuery(householdDebtListQuerySchema, query)).length > 0);
    }
});

void test("R7: el resumen y los cobros solo admiten sus parametros", () => {
    assert.deepEqual(parseSearchQuery(householdDebtSummaryQuerySchema, { grupo: UUID }), { grupo: UUID });
    assert.deepEqual(
        fieldsOf(() => parseSearchQuery(householdDebtSummaryQuerySchema, { grupo: UUID, page: "1" })),
        ["page"],
    );
    assert.deepEqual(
        fieldsOf(() => parseSearchQuery(householdDebtSummaryQuerySchema, {})),
        ["grupo"],
    );
    const page = parseSearchQuery(householdDebtCollectionListQuerySchema, { page: "3", limit: "10" });
    assert.deepEqual([page.page, page.limit], [3, 10]);
    assert.deepEqual(
        fieldsOf(() => parseSearchQuery(householdDebtCollectionListQuerySchema, { estado: "ACTIVE" })),
        ["estado"],
    );
});
