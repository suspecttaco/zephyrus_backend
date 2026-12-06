import { BUSINESS_TIME_ZONE, monthOf, monthRange } from "./month-range.js";
import type { MonthFilter } from "./month-range.js";

export interface ReportPeriod {
    from: Date;
    to: Date;
}

export const MAX_REPORT_RANGE_DAYS = 366;

// Tope de filas de hechos por consulta: acota memoria y tiempo de las tareas del pool; el cliente debe acotar el periodo.
export const MAX_REPORT_FACTS = 100_000;

// Tope de filas de las tablas del documento exportado (~100 ms de generación y ~100 páginas de PDF) y de bytes de salida.
export const MAX_EXPORT_ROWS = 5_000;
export const MAX_EXPORT_BYTES = 5 * 1024 * 1024;

export interface ReportPeriodFilter {
    month?: MonthFilter;
    from?: Date;
    to?: Date;
}

export function resolveReportPeriod(filter: ReportPeriodFilter, now: Date): ReportPeriod {
    if (filter.from && filter.to) return { from: filter.from, to: filter.to };
    return monthRange(filter.month ?? { month: currentMonth(now) }, now);
}

function currentMonth(now: Date): number {
    return Number(new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TIME_ZONE, month: "numeric" }).format(now));
}

export const ANALYTICS_DEFAULT_MONTHS = 6;

// A diferencia de los demás reportes, sin filtros abarca varios meses: una serie de un solo punto no sirve para tendencias.
export function resolveAnalyticsPeriod(filter: ReportPeriodFilter, now: Date): ReportPeriod {
    if (filter.from || filter.to || filter.month) return resolveReportPeriod(filter, now);
    const current = monthOf(now);
    const firstIndex = current.year * 12 + (current.month - 1) - (ANALYTICS_DEFAULT_MONTHS - 1);
    return {
        from: monthRange({ year: Math.floor(firstIndex / 12), month: (firstIndex % 12) + 1 }, now).from,
        to: monthRange(current, now).to,
    };
}

export interface CalendarMonth {
    month: string;
    from: Date;
    to: Date;
}

export function calendarMonths(period: ReportPeriod): CalendarMonth[] {
    const first = monthOf(period.from);
    const last = monthOf(new Date(period.to.getTime() - 1));
    const lastIndex = last.year * 12 + (last.month - 1);
    const months: CalendarMonth[] = [];
    for (let index = first.year * 12 + (first.month - 1); index <= lastIndex; index++) {
        const year = Math.floor(index / 12);
        const month = (index % 12) + 1;
        const { from, to } = monthRange({ year, month }, period.from);
        months.push({ month: `${String(year)}-${String(month).padStart(2, "0")}`, from, to });
    }
    return months;
}
