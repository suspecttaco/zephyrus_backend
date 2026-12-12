import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BOLA_ROWS } from "./bola-matrix.js";
import type { BolaRow } from "./bola-matrix.js";
import { execute, sameResponse, slotsOf, substitute } from "./bola-runner.js";
import { seedWorld } from "./bola-world.js";
import type { Actor, BolaHarness, HouseholdIds, IdField } from "./bola-world.js";

const ACTORS_UNDER_TEST: readonly Actor[] = ["owner", "stranger", "admin"];

function pathSlotsOf(row: BolaRow): IdField[] {
    const marks = new Proxy({} as HouseholdIds, { get: (_target, name) => `mark-${String(name)}-` });
    const [path] = row.request(marks).path.split("?");
    return slotsOf(row).filter((field) => path.includes(`mark-${field}-`));
}

function uppercased(ids: HouseholdIds, fields: readonly IdField[]): HouseholdIds {
    return fields.reduce((current, field) => substitute(current, field, ids[field].toUpperCase()), ids);
}

function ghosted(ids: HouseholdIds, fields: readonly IdField[], upper: boolean): HouseholdIds {
    return fields.reduce((current, field) => {
        const id = randomUUID();
        return substitute(current, field, upper ? id.toUpperCase() : id);
    }, ids);
}

export function rowsWithPathIds(): BolaRow[] {
    return BOLA_ROWS.filter((row) => pathSlotsOf(row).length > 0);
}

// Todos los ids de ruta pasan por el mismo analizador (route-params + normalizeId), asi que basta una fila por recurso;
// se prefiere una lectura porque comparte un solo mundo sembrado entre actores.
export function rowsOnePerResource(): BolaRow[] {
    const chosen = new Map<string, BolaRow>();
    for (const row of rowsWithPathIds()) {
        const resource = row.operation.split(" ")[1].split("/")[1];
        const current = chosen.get(resource);
        if (!current || (current.write && !row.write)) chosen.set(resource, row);
    }
    return [...chosen.values()];
}

// Un id UUID en mayusculas o mixto en la ruta debe dar el mismo estado (y cuerpo) que en minusculas para el dueno, el
// ajeno, el administrador global y un id fantasma, con memoria y con PostgreSQL.
export async function assertUuidCaseParams(harness: BolaHarness, rows: readonly BolaRow[]): Promise<number> {
    const problems: string[] = [];
    let comparisons = 0;
    for (const row of rows) {
        const fields = pathSlotsOf(row);
        const readWorld = row.write ? undefined : await seedWorld(harness);
        if (readWorld && row.prepare) await row.prepare(readWorld);
        for (const actor of ACTORS_UNDER_TEST) {
            const lowerWorld = readWorld ?? (await seedWorld(harness));
            if (!readWorld && row.prepare) await row.prepare(lowerWorld);
            const lower = await execute(lowerWorld, row, actor, lowerWorld.ids);
            const upperWorld = row.write ? await seedWorld(harness) : lowerWorld;
            if (row.write && row.prepare) await row.prepare(upperWorld);
            const upper = await execute(upperWorld, row, actor, uppercased(upperWorld.ids, fields));
            comparisons += 1;
            const tag = `${row.operation} ${actor}`;
            if (lower.status !== upper.status)
                problems.push(`${tag}: ${String(lower.status)} != ${String(upper.status)}`);
            else if (!row.write || lower.status >= 400) {
                for (const diff of sameResponse(lower, upper)) problems.push(`${tag}: ${diff}`);
            }
            if (actor === "owner" && row.expect.owner < 300 && upper.status !== row.expect.owner) {
                problems.push(`${tag}: el dueno con mayusculas obtuvo ${String(upper.status)}`);
            }
        }
        const world = readWorld ?? (await seedWorld(harness));
        if (!readWorld && row.prepare) await row.prepare(world);
        const ghostLower = await execute(world, row, "owner", ghosted(world.ids, fields, false));
        const ghostUpper = await execute(world, row, "owner", ghosted(world.ids, fields, true));
        comparisons += 1;
        for (const diff of sameResponse(ghostLower, ghostUpper)) problems.push(`${row.operation} fantasma: ${diff}`);
    }
    assert.deepEqual(problems, []);
    return comparisons;
}
