import { monthRange } from "../../src/application/month-range.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";
import { SettlementStatus } from "../../src/domain/enums.js";
import type { CategoryListQuery } from "../../src/domain/repositories/expense-category-repository.js";
import type { ParticipationListQuery } from "../../src/domain/repositories/expense-participation-repository.js";
import type { ExpenseSearchQuery } from "../../src/domain/repositories/expense-repository.js";
import type { GroupListQuery } from "../../src/domain/repositories/group-repository.js";
import type { SettlementSearchQuery } from "../../src/domain/repositories/settlement-repository.js";
import type { UserListQuery } from "../../src/domain/repositories/user-repository.js";
import { PENDING_SETTLEMENT_STATUSES, CLOSED_SETTLEMENT_STATUSES } from "../../src/domain/settlement-status-groups.js";
import type { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import type { PerfFixtures } from "./synthetic-data.js";

export type PostgresRepositories = ReturnType<typeof createPostgresRepositories>;
export type CatalogFamily = "expenses" | "settlements" | "participations" | "groups" | "categories" | "users";

export interface CatalogEntry {
    name: string;
    family: CatalogFamily;
    run(repos: PostgresRepositories): Promise<unknown>;
    expectedIndexes: readonly string[];
    automated: boolean;
    // false cuando un Seq Scan es la elección legítima del planificador (tabla diminuta o filtro de gran selectividad).
    planChecked: boolean;
    note?: string;
    covers: readonly string[];
    // Filas que la base debe producir antes de descartar el desplazamiento (página * límite); ausente si no hay LIMIT.
    window?: number;
}

export const PAGE_FIRST = { page: 1, limit: 20 } as const;
export const PAGE_MIDDLE = { page: 50, limit: 20 } as const;
export const PAGE_WORST = { page: 10_000, limit: 100 } as const;

const PAGES = [
    ["p1", PAGE_FIRST],
    ["mid", PAGE_MIDDLE],
    ["worst", PAGE_WORST],
] as const;

type Surface<T> = Record<keyof T, true>;

// Un campo nuevo en un puerto de búsqueda rompe la compilación aquí y obliga a decidir cómo se mide.
export const SEARCH_SURFACE = {
    expenses: {
        page: true,
        limit: true,
        sortBy: true,
        order: true,
        from: true,
        to: true,
        groupId: true,
        categoryId: true,
        paidBy: true,
        includeDeleted: true,
    } satisfies Surface<ExpenseSearchQuery>,
    settlements: {
        page: true,
        limit: true,
        sortBy: true,
        order: true,
        groupId: true,
        fromUserId: true,
        toUserId: true,
        status: true,
        statuses: true,
        includeDeleted: true,
    } satisfies Surface<SettlementSearchQuery>,
    participations: {
        page: true,
        limit: true,
        sortBy: true,
        order: true,
        expenseId: true,
        userId: true,
        groupId: true,
        includeDeleted: true,
    } satisfies Surface<ParticipationListQuery>,
    groups: {
        page: true,
        limit: true,
        sortBy: true,
        order: true,
        createdBy: true,
        includeDeleted: true,
    } satisfies Surface<GroupListQuery>,
    categories: { page: true, limit: true, sortBy: true, order: true, q: true } satisfies Surface<CategoryListQuery>,
    users: { page: true, limit: true, sortBy: true, order: true } satisfies Surface<UserListQuery>,
} as const;

// includeDeleted no se expone por HTTP: solo lo usa la restauración, que lee por id.
export const UNMEASURED_FIELDS: readonly string[] = [
    "expenses.includeDeleted",
    "settlements.includeDeleted",
    "participations.includeDeleted",
    "groups.includeDeleted",
];

const ix = {
    expensesGroupDate: "ix_gastos_grupo_fecha",
    // Parcial y cubriente (eliminado_en IS NULL): el planificador puede preferirlo a ix_gastos_grupo_fecha en las mismas consultas.
    expensesReport: "ix_gastos_reporte",
    // Único (grupo_id, folio): con el prefijo del hogar también sirve para localizar las filas de un hogar.
    expensesFolio: "ux_gastos_grupo_folio",
    expensesCategory: "ix_gastos_categoria_id",
    expensesPaidBy: "ix_gastos_pagado_por",
    settlementsGroup: "ix_liquidaciones_grupo_id",
    settlementsParties: "ix_liquidaciones_de_para",
    participationsUnique: "uq_participaciones_gasto_gasto_usuario",
    participationsUser: "ix_participaciones_gasto_usuario_id",
    membersUser: "ix_miembros_grupo_usuario_id",
} as const;

function windowOf(query: { page: number; limit: number }): number {
    return query.page * query.limit;
}

export function buildCatalog(
    fixtures: PerfFixtures,
    options: { expenseIndexes?: readonly string[]; settlementIndexes?: readonly string[] } = {},
): CatalogEntry[] {
    const { hotGroupId, averageGroupId } = fixtures;
    const groups = [
        ["hot", hotGroupId],
        ["avg", averageGroupId],
    ] as const;
    const expenseIndexes = options.expenseIndexes ?? [ix.expensesGroupDate, ix.expensesReport, ix.expensesFolio];
    const settlementIndexes = options.settlementIndexes ?? [ix.settlementsGroup];
    const month = monthRange(
        { year: Number(fixtures.month.slice(0, 4)), month: Number(fixtures.month.slice(5)) },
        new Date("2026-01-01T00:00:00.000Z"),
        DEFAULT_TIME_ZONE,
    );
    const entries: CatalogEntry[] = [];
    const add = (entry: Omit<CatalogEntry, "automated" | "planChecked"> & Partial<CatalogEntry>): void => {
        entries.push({ automated: true, planChecked: true, ...entry });
    };

    const expenses = (name: string, query: Partial<ExpenseSearchQuery>, extra: Partial<CatalogEntry> = {}) => {
        add({
            name,
            family: "expenses",
            run: (repos) => repos.expenseRepository.search({ ...PAGE_FIRST, ...query }),
            expectedIndexes: expenseIndexes,
            covers: Object.keys(query).map((key) => `expenses.${key}`),
            window: windowOf({ ...PAGE_FIRST, ...query }),
            ...extra,
        });
    };
    const settlements = (name: string, query: Partial<SettlementSearchQuery>, extra: Partial<CatalogEntry> = {}) => {
        add({
            name,
            family: "settlements",
            run: (repos) => repos.settlementRepository.search({ ...PAGE_FIRST, ...query }),
            expectedIndexes: settlementIndexes,
            covers: Object.keys(query).map((key) => `settlements.${key}`),
            window: windowOf({ ...PAGE_FIRST, ...query }),
            ...extra,
        });
    };

    for (const [scope, groupId] of groups) {
        for (const [label, page] of PAGES) {
            expenses(`Q1-expenses-default-${scope}-${label}`, { ...page, groupId });
            settlements(`Q6-settlements-default-${scope}-${label}`, { ...page, groupId });
        }
        expenses(`Q2-expenses-month-${scope}-p1`, { groupId, ...month });
        expenses(`Q2-expenses-month-${scope}-mid`, { groupId, ...month, page: 3 });
        expenses(
            `Q3-expenses-category-${scope}-p1`,
            { groupId, categoryId: fixtures.categoryId },
            { expectedIndexes: [...expenseIndexes, ix.expensesCategory] },
        );
        expenses(
            `Q3-expenses-category-${scope}-mid`,
            { groupId, categoryId: fixtures.categoryId, page: 5 },
            { expectedIndexes: [...expenseIndexes, ix.expensesCategory] },
        );
        expenses(`Q4-expenses-amount-${scope}-p1`, { groupId, sortBy: "amountInCents", order: "desc" });
        expenses(`Q4-expenses-created-${scope}-p1`, { groupId, sortBy: "createdAt", order: "asc" });
        expenses(`Q5-expenses-range-${scope}-p1`, { groupId, from: fixtures.rangeFrom, to: fixtures.rangeTo });
        settlements(`Q6-settlements-amount-${scope}-p1`, { groupId, sortBy: "amountInCents", order: "desc" });
        settlements(`Q6-settlements-status-${scope}-p1`, { groupId, sortBy: "status", order: "asc" });
        settlements(`Q7-settlements-pending-${scope}-p1`, { groupId, statuses: PENDING_SETTLEMENT_STATUSES });
        settlements(`Q7-settlements-pending-${scope}-mid`, {
            groupId,
            statuses: PENDING_SETTLEMENT_STATUSES,
            page: 20,
        });
        settlements(`Q7-settlements-closed-${scope}-p1`, { groupId, statuses: CLOSED_SETTLEMENT_STATUSES });
        settlements(`Q7-settlements-single-status-${scope}-p1`, { groupId, status: SettlementStatus.NOTIFIED });
        settlements(
            `Q8-settlements-parties-${scope}-p1`,
            { groupId, fromUserId: fixtures.adminUserId, toUserId: fixtures.secondUserId },
            { expectedIndexes: [...settlementIndexes, ix.settlementsParties] },
        );
    }
    expenses(
        "Q3-expenses-paid-by-hot-p1",
        { groupId: hotGroupId, paidBy: fixtures.adminUserId },
        { expectedIndexes: [...expenseIndexes, ix.expensesPaidBy] },
    );
    settlements(
        "Q8-settlements-user-only-p1",
        { fromUserId: fixtures.adminUserId, toUserId: fixtures.secondUserId },
        { expectedIndexes: [ix.settlementsParties] },
    );

    add({
        name: "Q9-participations-by-expense-p1",
        family: "participations",
        run: (repos) =>
            repos.expenseParticipationRepository.list({ ...PAGE_FIRST, expenseId: fixtures.participationExpenseId }),
        expectedIndexes: [ix.participationsUnique],
        window: PAGE_FIRST.limit,
        covers: ["participations.expenseId", "participations.page", "participations.limit"],
    });
    add({
        name: "Q9-participations-by-expense-batch",
        family: "participations",
        run: (repos) => repos.expenseParticipationRepository.findByExpenseIds(fixtures.expenseIds),
        expectedIndexes: [ix.participationsUnique],
        covers: [],
    });
    add({
        name: "Q9-participations-by-user-p1",
        family: "participations",
        run: (repos) =>
            repos.expenseParticipationRepository.list({
                ...PAGE_FIRST,
                userId: fixtures.adminUserId,
                sortBy: "amountInCents",
                order: "desc",
            }),
        expectedIndexes: [ix.participationsUser],
        planChecked: false,
        note: "un usuario del hogar caliente participa en un porcentaje alto de la tabla: el Seq Scan puede ser legítimo",
        covers: ["participations.userId", "participations.sortBy", "participations.order"],
    });
    add({
        name: "Q9-participations-by-group-avg-p1",
        family: "participations",
        run: (repos) => repos.expenseParticipationRepository.list({ ...PAGE_FIRST, groupId: averageGroupId }),
        expectedIndexes: [...expenseIndexes, ix.participationsUnique],
        planChecked: false,
        note: "el planificador prefiere un hash join con Seq Scan de participaciones frente a un bucle por los gastos del hogar",
        covers: ["participations.groupId"],
    });
    add({
        name: "Q9-participations-by-group-hot-p1",
        family: "participations",
        run: (repos) => repos.expenseParticipationRepository.list({ ...PAGE_FIRST, groupId: hotGroupId }),
        expectedIndexes: [...expenseIndexes, ix.participationsUnique],
        planChecked: false,
        note: "el hogar caliente concentra el 20 % de los gastos: el join puede recorrer la tabla completa",
        covers: ["participations.groupId"],
    });

    for (const [label, page] of [PAGES[0], PAGES[1]] as const) {
        add({
            name: `Q10-groups-by-member-${label}`,
            family: "groups",
            run: (repos) => repos.groupRepository.listByMember(fixtures.adminUserId, page),
            expectedIndexes: [ix.membersUser],
            planChecked: false,
            note: "miembros_grupo tiene unas centenas o miles de filas: el Seq Scan es la elección correcta del planificador",
            covers: ["groups.page", "groups.limit"],
        });
    }
    add({
        name: "Q10-groups-list-created-by-p1",
        family: "groups",
        run: (repos) =>
            repos.groupRepository.list({
                ...PAGE_FIRST,
                createdBy: fixtures.adminUserId,
                sortBy: "name",
                order: "asc",
            }),
        expectedIndexes: [],
        planChecked: false,
        note: "grupos_hogar es una tabla pequeña",
        covers: ["groups.createdBy", "groups.sortBy", "groups.order"],
    });
    add({
        name: "Q11-categories-p1",
        family: "categories",
        run: (repos) => repos.expenseCategoryRepository.list({ ...PAGE_FIRST, sortBy: "name", order: "asc" }),
        expectedIndexes: [],
        planChecked: false,
        note: "catálogo de unas decenas de filas, cacheado con TTL largo",
        covers: ["categories.page", "categories.limit", "categories.sortBy", "categories.order"],
    });
    add({
        name: "Q13-categories-q",
        family: "categories",
        run: (repos) => repos.expenseCategoryRepository.list({ ...PAGE_FIRST, q: "a", sortBy: "name", order: "asc" }),
        expectedIndexes: [],
        planChecked: false,
        note: "búsqueda por subcadena (ILIKE) sobre el catálogo: Seq Scan aceptable en una tabla pequeña",
        covers: ["categories.q"],
    });
    for (const [label, page, sortBy] of [
        ["p1", PAGE_FIRST, "createdAt"],
        ["mid", PAGE_MIDDLE, "email"],
        ["name", PAGE_FIRST, "name"],
    ] as const) {
        add({
            name: `Q12-users-list-${label}`,
            family: "users",
            run: (repos) => repos.userRepository.list({ ...page, sortBy, order: "desc" }),
            expectedIndexes: [],
            planChecked: false,
            note: "orden por columna sin índice dedicado: Sort de todas las filas de users",
            covers: ["users.page", "users.limit", "users.sortBy", "users.order"],
        });
    }
    return entries;
}

export function coveredFields(entries: readonly CatalogEntry[]): Set<string> {
    const covered = new Set<string>();
    for (const entry of entries) {
        covered.add(`${entry.family}.page`);
        covered.add(`${entry.family}.limit`);
        for (const field of entry.covers) covered.add(field);
    }
    return covered;
}

export function surfaceFields(): string[] {
    return Object.entries(SEARCH_SURFACE).flatMap(([family, fields]) =>
        Object.keys(fields).map((field) => `${family}.${field}`),
    );
}
