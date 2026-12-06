import { pairOf } from "../../src/domain/cross-balance-deltas.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import type { Actor, Body, EntitiesApp } from "./entities-support.js";
import { addAccount, addBudget, addExpense, addShare } from "./report-facts.js";

export const MES = "2026-11";
export const NOVEMBER_FIRST = new Date("2026-11-01T06:00:00Z");
export const DECEMBER_FIRST = new Date("2026-12-01T06:00:00Z");

export type ExportRoute = "excel" | "pdf" | "csv" | "export-csv";

export const REPORT_PATHS = ["balance", "distribucion-gastos", "gasto-vs-presupuesto"] as const;

// ana administra el hogar, beto es miembro, lector solo lee; ajeno y adminGlobal no pertenecen al hogar.
export async function reportsHttpWorld(app: EntitiesApp) {
    const [ana, beto, lector, ajeno, adminGlobal] = [
        await app.actor(),
        await app.actor(),
        await app.actor(UserRole.READER),
        await app.actor(),
        await app.actor(UserRole.HOUSEHOLD_ADMIN),
    ];
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    const categoryId = await app.firstCategoryId();
    const path = (report: string, query = `mes=${MES}`, groupId = group.id): string =>
        `/api/v1/reportes/${report}?grupo=${groupId}${query === "" ? "" : `&${query}`}`;
    const get = (report: string, who?: Actor, query?: string, groupId?: string) =>
        app.call("GET", path(report, query, groupId), who);
    const exportPath = (format: ExportRoute, query = "", groupId = group.id): string =>
        `${format === "export-csv" ? "/api/v1/reports/export-csv" : `/api/v1/reportes/exportar/${format}`}?grupo=${groupId}${query === "" ? "" : `&${query}`}`;
    const download = async (format: ExportRoute, who?: Actor, query?: string, groupId?: string) => {
        const response = await app.send("GET", exportPath(format, query, groupId), { token: who?.token });
        const bytes = new Uint8Array(await response.arrayBuffer());
        const isJson = (response.headers.get("content-type") ?? "").includes("json");
        const body = isJson ? (JSON.parse(Buffer.from(bytes).toString("utf8")) as Body) : {};
        return { status: response.status, headers: response.headers, bytes, body };
    };
    const { repos } = app;
    return {
        app,
        ana,
        beto,
        lector,
        ajeno,
        adminGlobal,
        group,
        categoryId,
        path,
        get,
        exportPath,
        download,
        rename: (who: Actor, name: string) => repos.userRepository.save(who.user.withProfile({ name })),
        spend: async (props: { paidBy?: Actor; amountInCents: number; shares?: [Actor, number][]; date?: Date }) => {
            const expense = await addExpense(repos, {
                groupId: group.id,
                categoryId,
                paidBy: (props.paidBy ?? ana).user.id,
                amountInCents: props.amountInCents,
                date: props.date ?? new Date("2026-11-10T12:00:00Z"),
            });
            for (const [who, cents] of props.shares ?? []) await addShare(repos, expense.id, who.user.id, cents);
            return expense;
        },
        owes: (debtor: Actor, creditor: Actor, cents: number) =>
            repos.crossBalanceRepository.applyDeltas(group.id, [
                pairOf(debtor.user.id, creditor.user.id, Money.fromCents(cents)),
            ]),
        account: (who: Actor, props: Parameters<typeof addAccount>[1] = {}) =>
            addAccount(repos, { ...props, userId: who.user.id }),
        budget: (props: Parameters<typeof addBudget>[1]) =>
            addBudget(repos, {
                groupId: group.id,
                categoryId,
                periodStart: NOVEMBER_FIRST,
                periodEnd: DECEMBER_FIRST,
                ...props,
            }),
    };
}

export type ReportsHttpWorld = Awaited<ReturnType<typeof reportsHttpWorld>>;
