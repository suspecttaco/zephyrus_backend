import { readFileSync } from "node:fs";
import { BOLA_ROWS } from "./bola-matrix.js";
import type { BolaRow } from "./bola-matrix.js";

export type SampleMode = "all" | "family";

export const segmentOf = (row: BolaRow): string => row.operation.split(" ")[1].split("/")[1];

const methodOf = (row: BolaRow): string => row.operation.split(" ")[0];

// Cada fila aporta las claves que cubre: segmento de recurso, perfil de expectativas, clase de operacion y portadores.
function coverageKeys(row: BolaRow): string[] {
    return [
        `segment:${segmentOf(row)}`,
        `expect:${JSON.stringify(row.expect)}`,
        `class:${row.family}/${methodOf(row)}/${String(row.write)}/${String(row.sharedWorld === true)}`,
        `carriers:${row.carriers.join("+")}`,
    ];
}

export function sampleMode(env: NodeJS.ProcessEnv = process.env): SampleMode {
    const value = env.BOLA_SAMPLE ?? "all";
    if (value !== "all" && value !== "family") throw new Error(`BOLA_SAMPLE debe ser all o family, no ${value}`);
    return value;
}

// Las rutas cuyo fuente cambio: el texto de un enrutador, controlador o caso de uso nombra el segmento de sus rutas.
export function rowsTouchedBy(
    files: readonly string[],
    rows: readonly BolaRow[] = BOLA_ROWS,
    read: (file: string) => string = (file) => readFileSync(file, "utf8"),
): BolaRow[] {
    const texts = files.flatMap((file) => {
        try {
            return [read(file)];
        } catch {
            return [];
        }
    });
    return rows.filter((row) => texts.some((text) => text.includes(`/${segmentOf(row)}`)));
}

export function changedFilesOf(env: NodeJS.ProcessEnv = process.env): string[] {
    return (env.BOLA_CHANGED ?? "")
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");
}

export function selectRows(
    mode: SampleMode,
    rows: readonly BolaRow[] = BOLA_ROWS,
    changed: readonly BolaRow[] = [],
): BolaRow[] {
    if (mode === "all") return [...rows];
    const seen = new Set<string>();
    const touched = new Set(changed.map((row) => row.operation));
    return rows.filter((row) => {
        const keys = coverageKeys(row);
        const adds = keys.some((key) => !seen.has(key));
        for (const key of keys) seen.add(key);
        return adds || touched.has(row.operation);
    });
}

export function currentRows(env: NodeJS.ProcessEnv = process.env): BolaRow[] {
    const mode = sampleMode(env);
    return selectRows(mode, BOLA_ROWS, mode === "family" ? rowsTouchedBy(changedFilesOf(env)) : []);
}

// Reparto determinista y sin solapes: la fila i va al fragmento i mod count.
export function shardRows(rows: readonly BolaRow[], index: number, count: number): BolaRow[] {
    if (!Number.isInteger(count) || count < 1 || !Number.isInteger(index) || index < 0 || index >= count) {
        throw new Error(`fragmento ${String(index)} de ${String(count)} no valido`);
    }
    return rows.filter((_, position) => position % count === index);
}

export function coverageOf(rows: readonly BolaRow[]): Set<string> {
    return new Set(rows.flatMap(coverageKeys));
}
