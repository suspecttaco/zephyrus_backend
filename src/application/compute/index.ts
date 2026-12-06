import type { ComputeInput, ComputeOutput, ComputeTaskName } from "../compute-pool.js";
import { cpuBurn } from "./cpu-burn.js";
import type { DocumentRenderers } from "./document-renderers.js";
import { echo } from "./echo.js";
import { fail } from "./fail.js";
import { budgetVsActual } from "./reports/budget-vs-actual.js";
import { renderCsv } from "./reports/csv-renderer.js";
import { buildExecutiveDocument } from "./reports/executive-document.js";
import { householdAnalytics } from "./reports/household-analytics.js";
import { householdBalance } from "./reports/household-balance.js";
import { householdDistribution } from "./reports/household-distribution.js";
import { personalBalance } from "./reports/personal-balance.js";
import { personalDistribution } from "./reports/personal-distribution.js";
import { simplifiedDebts } from "./reports/simplified-debts.js";

// Solo el renderizado de documentos es asíncrono: las librerías de PDF y xlsx lo son.
export type AsyncTaskName = "reports.export-xlsx" | "reports.export-pdf";

export type ComputeTasks = {
    [N in Exclude<ComputeTaskName, AsyncTaskName>]: (input: ComputeInput<N>) => ComputeOutput<N>;
} & {
    [N in AsyncTaskName]: (input: ComputeInput<N>) => Promise<ComputeOutput<N>>;
};

// threadId y los generadores llegan de fuera para que esta capa no importe Node ni paquetes.
export function createComputeTasks(env: { threadId: number; documents?: DocumentRenderers }): ComputeTasks {
    const renderers = (): DocumentRenderers => {
        if (!env.documents) throw new Error("document renderers unavailable");
        return env.documents;
    };
    return {
        "diagnostic.cpu-burn": cpuBurn,
        "diagnostic.echo": echo,
        "diagnostic.thread-id": () => ({ threadId: env.threadId }),
        "diagnostic.fail": fail,
        "reports.household-balance": householdBalance,
        "reports.personal-balance": personalBalance,
        "reports.household-distribution": householdDistribution,
        "reports.personal-distribution": personalDistribution,
        "reports.budget-vs-actual": budgetVsActual,
        "reports.household-analytics": householdAnalytics,
        "reports.simplified-debts": simplifiedDebts,
        "reports.export-xlsx": async (input) => ({ bytes: await renderers().xlsx(buildExecutiveDocument(input)) }),
        "reports.export-pdf": async (input) => ({ bytes: await renderers().pdf(buildExecutiveDocument(input)) }),
        "reports.export-csv": (input) => ({ bytes: renderCsv(buildExecutiveDocument(input)) }),
    };
}

const TASK_NAMES: ReadonlySet<string> = new Set(Object.keys(createComputeTasks({ threadId: 0 })));

export function isComputeTaskName(name: string): name is ComputeTaskName {
    return TASK_NAMES.has(name);
}
