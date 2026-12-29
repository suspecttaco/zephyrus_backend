import { basename } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../../src/presentation/openapi/openapi.js";
import type { DocumentedOperation } from "../../src/presentation/openapi/openapi.js";
import { observedStatuses, runCells } from "./bola-runner.js";
import { perCellAccountEmail } from "./bola-throttle.js";
import type { CellResult } from "./bola-runner.js";
import { currentRows, sampleMode, shardRows } from "./bola-sample.js";
import { assertCellInvariants, assertCells, assertEffects } from "./bola-scenarios.js";
import type { BolaRow } from "./bola-matrix.js";
import { ACTORS } from "./bola-world.js";
import type { BolaHarness } from "./bola-world.js";
import type { EffectFloors } from "./bola-scenarios.js";
import { startRbacApp } from "./rbac-support.js";
import type { RbacApp } from "./rbac-support.js";

// Repartir la matriz en procesos distintos es lo que la acorta: node:test reparte archivos, no pruebas.
export const SHARD_COUNT = 16;

// Una celda de escritura siembra un mundo entero (~0,5 s): sola, la matriz tarda ~8 min y sin fragmentar supera el limite.
export const CELLS_TIMEOUT_MS = 900_000;

const label = (operation: DocumentedOperation): string => `${operation.method.toUpperCase()} ${operation.path}`;

export function shardIndexOf(file: string): number {
    const match = /-shard-(\d+)\./.exec(basename(file));
    if (!match) throw new Error(`${file} no es un archivo de fragmento (bola-matrix-shard-<n>)`);
    return Number(match[1]);
}

// La medicion de huella depende solo de la fila (escritura sin mundo compartido), asi que el piso de cada
// fragmento se calcula exacto y la suma de los fragmentos es el piso de la matriz completa.
export function effectFloorsFor(rows: readonly BolaRow[], mode = sampleMode()): EffectFloors {
    if (mode === "family") return { denied: 0, changed: 0 };
    const measured = rows.filter((row) => row.write && !row.sharedWorld);
    const outcomes = measured.flatMap((row) =>
        ACTORS.map((actor) => ({ operation: row.operation, status: row.expect[actor] })),
    );
    return {
        denied: outcomes.filter((cell) => [401, 403, 404].includes(cell.status)).length,
        changed: new Set(
            outcomes.filter((cell) => cell.status >= 200 && cell.status < 300).map((cell) => cell.operation),
        ).size,
    };
}

export function statusesUndeclared(operations: readonly BolaRow[]): string[] {
    const document = buildOpenApiDocument() as unknown as {
        paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    const wanted = new Set(operations.map((row) => row.operation));
    const undeclared: string[] = [];
    for (const operation of OPENAPI_OPERATIONS) {
        if (!wanted.has(label(operation))) continue;
        const declared = new Set(Object.keys(document.paths[operation.path][operation.method].responses));
        for (const status of observedStatuses.get(label(operation)) ?? []) {
            if (!declared.has(String(status))) undeclared.push(`${label(operation)}: ${String(status)}`);
        }
    }
    return undeclared;
}

export function registerBolaShard(
    file: string,
    context: { name: string; open: () => Promise<BolaHarness>; close: () => Promise<void> },
    count = SHARD_COUNT,
): void {
    const index = shardIndexOf(file);
    const rows = shardRows(currentRows(), index, count);
    const title = `fragmento ${String(index + 1)}/${String(count)} ${context.name}`;
    let harness: BolaHarness;
    let cells: CellResult[] | undefined;
    const allCells = async (): Promise<CellResult[]> => (cells ??= await runCells(harness, rows));

    before(async () => {
        harness = await context.open();
    });
    after(async () => {
        await context.close();
    });

    void test(
        `${title}: cada celda responde el estado de la politica y cumple las invariantes`,
        { timeout: CELLS_TIMEOUT_MS },
        async () => {
            const results = await allCells();
            assertCells(results, rows);
            assertCellInvariants(results);
        },
    );

    void test(
        `${title}: una escritura denegada no cambia la huella del hogar`,
        { timeout: CELLS_TIMEOUT_MS },
        async () => {
            assertEffects(await allCells(), effectFloorsFor(rows));
        },
    );

    void test(
        `${title}: todo estado observado esta declarado en el documento de la operacion`,
        { timeout: CELLS_TIMEOUT_MS },
        async () => {
            await allCells();
            assert.deepEqual(statusesUndeclared(rows), []);
        },
    );
}

export function registerMemoryBolaShard(file: string): void {
    let app: RbacApp | undefined;
    const throttles = perCellAccountEmail();
    registerBolaShard(file, {
        name: "en memoria",
        open: async () => {
            app = await startRbacApp({ accountEmail: throttles.accountEmail });
            return { ...app, resetThrottles: throttles.reset };
        },
        close: async () => {
            await app?.close();
        },
    });
}
