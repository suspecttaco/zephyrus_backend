import type { ExecutiveReportData } from "../../executive-report-data.js";

export type CellKind = "text" | "integer" | "money" | "percent" | "month" | "id";
export type CellValue = string | number | null;

export interface Column {
    header: string;
    kind: CellKind;
    widthChars: number;
    align?: "left" | "right";
    xlsxOnly?: boolean;
}

export type Block =
    | { type: "facts"; title?: string; rows: { label: string; value: CellValue; kind: CellKind }[] }
    | {
          type: "table";
          title?: string;
          columns: Column[];
          rows: CellValue[][];
          footer?: CellValue[];
          only?: "xlsx" | "pdf";
      }
    | { type: "list"; title?: string; items: string[]; only?: "xlsx" | "pdf" }
    | { type: "note"; text: string };

export interface ExecutiveSection {
    sheetName: string;
    title: string;
    blocks: Block[];
}

export interface ExecutiveDocument {
    title: string;
    generatedAtMs: number;
    timeZone: string;
    subtitle: string[];
    sections: ExecutiveSection[];
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const NO_DATA = "Sin datos en el periodo";

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatterFor(timeZone: string): Intl.DateTimeFormat {
    let formatter = dateFormatters.get(timeZone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat("en-US", {
            timeZone,
            hourCycle: "h23",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
        });
        dateFormatters.set(timeZone, formatter);
    }
    return formatter;
}

function wallClock(ms: number, timeZone: string): Record<string, string> {
    const parts: Record<string, string> = {};
    for (const part of dateFormatterFor(timeZone).formatToParts(new Date(ms))) parts[part.type] = part.value;
    return parts;
}

export function formatDate(ms: number, timeZone: string): string {
    const { day, month, year } = wallClock(ms, timeZone);
    return `${day}/${month}/${year}`;
}

export function formatDateTime(ms: number, timeZone: string): string {
    const { hour, minute } = wallClock(ms, timeZone);
    return `${formatDate(ms, timeZone)} ${hour}:${minute}`;
}

export function formatCents(cents: number): string {
    const sign = cents < 0 ? "-" : "";
    const absolute = Math.abs(cents);
    const whole = String(Math.floor(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return `${sign}$${whole}.${String(absolute % 100).padStart(2, "0")}`;
}

export function formatPercent(value: number): string {
    const text = value.toFixed(2);
    return `${text === "-0.00" ? "0.00" : text}%`;
}

export function formatMonthLabel(month: string): string {
    const [year, number] = month.split("-");
    return `${MONTHS[Number(number) - 1] ?? number} ${year}`;
}

// Un `to` exclusivo a medianoche local se muestra como el día anterior.
export function formatPeriod(period: { fromMs: number; toMs: number }, timeZone: string): string {
    return `${formatDate(period.fromMs, timeZone)} al ${formatDate(period.toMs - 1, timeZone)}`;
}

const CONTROL_OR_INVALID_XML = /[\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}]/gu;
const CONTROL_OR_INVALID_CSV = /(?![\t\n\r])[\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}]/gu;

export function sanitizeText(text: string, mode: "xlsx" | "pdf" | "csv"): string {
    // El CSV conserva \t, \n y \r: el escapado de saltos y la guarda de fórmulas los necesitan.
    if (mode === "csv") return text.replace(CONTROL_OR_INVALID_CSV, "");
    const clean = text.replace(CONTROL_OR_INVALID_XML, "");
    if (mode === "xlsx") return clean;
    // Las fuentes estándar del PDF solo cubren Latin-1: lo demás saldría corrupto sin aviso.
    return clean.replace(/[^\x20-\x7E\xA0-\xFF]/gu, "?");
}

export function countExportRows(data: ExecutiveReportData): number {
    return (
        data.balance.members.length +
        data.distribution.byCategory.length +
        data.distribution.byPerson.length +
        data.budget.rows.length +
        data.budget.unbudgeted.length +
        data.analytics.series.length +
        data.analytics.members.length +
        data.analytics.debts.nodes.length +
        data.analytics.debts.edges.length
    );
}

const TREND_TEXT = {
    up: "Al alza",
    down: "A la baja",
    flat: "Estable",
    insufficient_data: "Datos insuficientes (se requieren 3 meses completos)",
} as const;

const yesNo = (value: boolean): string => (value ? "Sí" : "No");

function situation(netInCents: number): string {
    if (netInCents > 0) return "Le deben";
    return netInCents < 0 ? "Debe" : "Saldado";
}

export function buildExecutiveDocument(data: ExecutiveReportData): ExecutiveDocument {
    const names = new Map(data.memberNames.map(({ userId, name }) => [userId, name]));
    const labelOf = (userId: string): string => {
        const name = names.get(userId);
        return name ?? `Ex miembro (${userId.slice(0, 8)})`;
    };
    const { balance, distribution, budget, analytics } = data;
    const { summary, trend, debts } = analytics;
    const isEmpty =
        balance.expenseCount === 0 &&
        distribution.byCategory.length === 0 &&
        budget.rows.length === 0 &&
        budget.unbudgeted.length === 0 &&
        debts.edges.length === 0 &&
        balance.members.every((member) => member.netInCents === 0);
    const emptyNote: Block[] = isEmpty ? [{ type: "note", text: NO_DATA }] : [];
    const nameColumn: Column = { header: "Miembro", kind: "text", widthChars: 28 };
    const idColumn: Column = { header: "Id de usuario", kind: "id", widthChars: 38, xlsxOnly: true };
    const money = (header: string, widthChars = 16): Column => ({ header, kind: "money", widthChars, align: "right" });
    const count = (header: string, widthChars = 10): Column => ({
        header,
        kind: "integer",
        widthChars,
        align: "right",
    });
    const percent = (header: string, widthChars = 12): Column => ({
        header,
        kind: "percent",
        widthChars,
        align: "right",
    });
    const resumen: ExecutiveSection = {
        sheetName: "Resumen",
        title: "Resumen ejecutivo",
        blocks: [
            ...emptyNote,
            {
                type: "facts",
                rows: [
                    { label: "Hogar", value: data.group.name, kind: "text" },
                    { label: "Periodo", value: formatPeriod(data.period, data.timeZone), kind: "text" },
                    {
                        label: "Generado",
                        value: `${formatDateTime(data.generatedAtMs, data.timeZone)} (${data.timeZone})`,
                        kind: "text",
                    },
                    { label: "Gasto total", value: summary.totalInCents, kind: "money" },
                    { label: "Número de gastos", value: summary.expenseCount, kind: "integer" },
                    { label: "Promedio mensual", value: summary.averageMonthlyInCents, kind: "money" },
                    { label: "Mediana mensual", value: summary.medianMonthlyInCents, kind: "money" },
                    { label: "Mes más alto", value: summary.highestMonth?.month ?? null, kind: "month" },
                    {
                        label: "Total del mes más alto",
                        value: summary.highestMonth?.totalInCents ?? null,
                        kind: "money",
                    },
                    { label: "Mes más bajo", value: summary.lowestMonth?.month ?? null, kind: "month" },
                    {
                        label: "Total del mes más bajo",
                        value: summary.lowestMonth?.totalInCents ?? null,
                        kind: "money",
                    },
                    { label: "Tendencia", value: TREND_TEXT[trend.direction], kind: "text" },
                    { label: "Total adeudado entre miembros", value: balance.totalOwedInCents, kind: "money" },
                    { label: "Presupuesto: límite", value: budget.totals.limitInCents, kind: "money" },
                    { label: "Presupuesto: consumido", value: budget.totals.consumedInCents, kind: "money" },
                    { label: "Presupuesto: desvío", value: budget.totals.deviationInCents, kind: "money" },
                    { label: "Presupuesto: % usado", value: budget.totals.usedPercent, kind: "percent" },
                    { label: "Pagos para saldar", value: debts.transferCount, kind: "integer" },
                    { label: "Monto total de los pagos", value: debts.totalTransferInCents, kind: "money" },
                ],
            },
        ],
    };

    const balanceSection: ExecutiveSection = {
        sheetName: "Balance",
        title: "Balance del hogar",
        blocks: [
            {
                type: "table",
                title: "Saldo neto por miembro",
                columns: [
                    nameColumn,
                    idColumn,
                    money("Saldo neto"),
                    { header: "Situación", kind: "text", widthChars: 14 },
                ],
                rows: balance.members.map((member) => [
                    labelOf(member.userId),
                    member.userId,
                    member.netInCents,
                    situation(member.netInCents),
                ]),
            },
            {
                type: "facts",
                title: "Gasto del periodo",
                rows: [
                    { label: "Gastos", value: balance.expenseCount, kind: "integer" },
                    { label: "Importe de los gastos", value: balance.expensesInCents, kind: "money" },
                    { label: "Total adeudado entre miembros", value: balance.totalOwedInCents, kind: "money" },
                ],
            },
        ],
    };

    const distributionSection: ExecutiveSection = {
        sheetName: "Distribución",
        title: "Distribución del gasto",
        blocks: [
            {
                type: "table",
                title: "Por categoría",
                columns: [
                    { header: "Categoría", kind: "text", widthChars: 28 },
                    count("Gastos"),
                    money("Total"),
                    percent("% del total"),
                ],
                rows: distribution.byCategory.map((row) => [
                    row.categoryName,
                    row.count,
                    row.totalInCents,
                    row.percent,
                ]),
                footer: ["Total", distribution.expenseCount, distribution.totalInCents, null],
            },
            {
                type: "table",
                title: "Por persona",
                columns: [nameColumn, idColumn, money("Pagó"), money("Le correspondía")],
                rows: distribution.byPerson.map((row) => [
                    labelOf(row.userId),
                    row.userId,
                    row.paidInCents,
                    row.owedInCents,
                ]),
            },
        ],
    };

    const budgetSection: ExecutiveSection = {
        sheetName: "Presupuesto",
        title: "Gasto contra presupuesto",
        blocks: [
            {
                type: "table",
                title: "Presupuestos del periodo",
                columns: [
                    { header: "Categoría", kind: "text", widthChars: 24 },
                    { header: "Desde", kind: "text", widthChars: 12 },
                    { header: "Hasta", kind: "text", widthChars: 12 },
                    money("Límite", 14),
                    money("Consumido", 14),
                    money("Restante", 14),
                    money("Desvío", 14),
                    percent("% usado", 10),
                    { header: "Excedido", kind: "text", widthChars: 10 },
                ],
                rows: budget.rows.map((row) => [
                    row.categoryName,
                    formatDate(row.periodStartMs, data.timeZone),
                    formatDate(row.periodEndMs - 1, data.timeZone),
                    row.limitInCents,
                    row.consumedInCents,
                    row.remainingInCents,
                    row.deviationInCents,
                    row.usedPercent,
                    yesNo(row.exceeded),
                ]),
                footer: [
                    "Total",
                    null,
                    null,
                    budget.totals.limitInCents,
                    budget.totals.consumedInCents,
                    null,
                    budget.totals.deviationInCents,
                    budget.totals.usedPercent,
                    null,
                ],
            },
            {
                type: "table",
                title: "Sin presupuesto",
                columns: [{ header: "Categoría", kind: "text", widthChars: 28 }, money("Gastado")],
                rows: budget.unbudgeted.map((row) => [row.categoryName, row.spentInCents]),
            },
        ],
    };

    const monthColumns: Column[] = analytics.series.flatMap((row) => [
        { ...money(`Pagó ${row.month}`), xlsxOnly: true },
        { ...money(`Le correspondía ${row.month}`, 20), xlsxOnly: true },
    ]);
    const analyticsSection: ExecutiveSection = {
        sheetName: "Analítica",
        title: "Analítica del gasto",
        blocks: [
            {
                type: "table",
                title: "Serie mensual",
                columns: [
                    { header: "Mes", kind: "month", widthChars: 12 },
                    { header: "Completo", kind: "text", widthChars: 10 },
                    count("Gastos"),
                    money("Total"),
                    money("Promedio por gasto"),
                    percent("Variación %"),
                ],
                rows: analytics.series.map((row) => [
                    row.month,
                    yesNo(row.complete),
                    row.expenseCount,
                    row.totalInCents,
                    row.averageExpenseInCents,
                    row.changePercent,
                ]),
            },
            {
                type: "facts",
                title: "Resumen",
                rows: [
                    { label: "Gastos", value: summary.expenseCount, kind: "integer" },
                    { label: "Total", value: summary.totalInCents, kind: "money" },
                    { label: "Meses considerados", value: summary.monthsCounted, kind: "integer" },
                    { label: "Promedio mensual", value: summary.averageMonthlyInCents, kind: "money" },
                    { label: "Mediana mensual", value: summary.medianMonthlyInCents, kind: "money" },
                    { label: "Mes más alto", value: summary.highestMonth?.month ?? null, kind: "month" },
                    {
                        label: "Total del mes más alto",
                        value: summary.highestMonth?.totalInCents ?? null,
                        kind: "money",
                    },
                    { label: "Mes más bajo", value: summary.lowestMonth?.month ?? null, kind: "month" },
                    {
                        label: "Total del mes más bajo",
                        value: summary.lowestMonth?.totalInCents ?? null,
                        kind: "money",
                    },
                ],
            },
            {
                type: "facts",
                title: "Percentiles por gasto",
                rows: [
                    { label: "Promedio", value: summary.expense.averageInCents, kind: "money" },
                    { label: "p50", value: summary.expense.p50InCents, kind: "money" },
                    { label: "p90", value: summary.expense.p90InCents, kind: "money" },
                    { label: "Máximo", value: summary.expense.maxInCents, kind: "money" },
                ],
            },
            {
                type: "facts",
                title: "Tendencia",
                rows: [
                    { label: "Método", value: "Regresión lineal", kind: "text" },
                    { label: "Puntos", value: trend.points, kind: "integer" },
                    { label: "Dirección", value: TREND_TEXT[trend.direction], kind: "text" },
                    { label: "Pendiente por mes", value: trend.slopeInCentsPerMonth, kind: "money" },
                    { label: "Pendiente (% de la media)", value: trend.slopePercentOfMean, kind: "percent" },
                ],
            },
            {
                type: "table",
                title: "Comparativa por miembro",
                columns: [
                    { ...nameColumn, widthChars: 20 },
                    idColumn,
                    money("Pagó", 13),
                    money("Le correspondía", 15),
                    money("Balance", 13),
                    percent("% pagado", 10),
                    percent("% correspondiente", 19),
                    count("Gastos pagados", 12),
                    money("Promedio mensual pagado", 19),
                    ...monthColumns,
                ],
                rows: analytics.members.map((member) => [
                    labelOf(member.userId),
                    member.userId,
                    member.paidInCents,
                    member.owedInCents,
                    member.balanceInCents,
                    member.paidPercent,
                    member.owedPercent,
                    member.expenseCount,
                    member.averageMonthlyPaidInCents,
                    ...analytics.series.flatMap((_, index) => [
                        member.paidByMonthInCents[index] ?? 0,
                        member.owedByMonthInCents[index] ?? 0,
                    ]),
                ]),
            },
        ],
    };

    const debtsSection: ExecutiveSection = {
        sheetName: "Deudas",
        title: "Deudas netas simplificadas",
        blocks: [
            {
                type: "table",
                title: "Saldo neto por miembro",
                columns: [nameColumn, idColumn, money("Saldo neto")],
                rows: debts.nodes.map((node) => [labelOf(node.userId), node.userId, node.netInCents]),
            },
            ...(debts.settled
                ? [{ type: "note" as const, text: "Hogar saldado" }]
                : [
                      {
                          type: "table" as const,
                          title: "Pagos mínimos para saldar",
                          only: "xlsx" as const,
                          columns: [
                              { header: "Deudor", kind: "text" as const, widthChars: 28 },
                              { header: "Acreedor", kind: "text" as const, widthChars: 28 },
                              money("Monto"),
                          ],
                          rows: debts.edges.map((edge) => [
                              labelOf(edge.debtorId),
                              labelOf(edge.creditorId),
                              edge.amountInCents,
                          ]),
                      },
                      {
                          type: "list" as const,
                          title: "Pagos mínimos para saldar",
                          only: "pdf" as const,
                          items: debts.edges.map(
                              (edge) =>
                                  `${labelOf(edge.debtorId)} paga ${formatCents(edge.amountInCents)} a ${labelOf(edge.creditorId)}`,
                          ),
                      },
                      {
                          type: "facts" as const,
                          rows: [
                              {
                                  label: "Total a transferir",
                                  value: debts.totalTransferInCents,
                                  kind: "money" as const,
                              },
                              { label: "Número de pagos", value: debts.transferCount, kind: "integer" as const },
                          ],
                      },
                  ]),
        ],
    };

    return {
        title: "Reporte ejecutivo del hogar",
        generatedAtMs: data.generatedAtMs,
        timeZone: data.timeZone,
        subtitle: [
            `Hogar: ${data.group.name}`,
            `Periodo: ${formatPeriod(data.period, data.timeZone)}`,
            `Generado: ${formatDateTime(data.generatedAtMs, data.timeZone)} (${data.timeZone})`,
        ],
        sections: [resumen, balanceSection, distributionSection, budgetSection, analyticsSection, debtsSection],
    };
}
