import type { ReportPeriod } from "./report-period.js";

// Solo para el cálculo por hogar: nunca se cachea nada que dependa del solicitante (cuentas y movimientos personales).
export interface ReportCache {
    read<T>(input: { groupId: string; report: string; period: ReportPeriod }, load: () => Promise<T>): Promise<T>;
}

export const passThroughReportCache: ReportCache = {
    read: (_input, load) => load(),
};
