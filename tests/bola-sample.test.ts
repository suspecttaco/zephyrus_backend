import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { BOLA_ROWS } from "./support/bola-matrix.js";
import {
    changedFilesOf,
    coverageOf,
    currentRows,
    rowsTouchedBy,
    sampleMode,
    segmentOf,
    selectRows,
    shardRows,
} from "./support/bola-sample.js";
import { SHARD_COUNT, effectFloorsFor, shardIndexOf } from "./support/bola-shard.js";
import { ACTORS } from "./support/bola-world.js";

const operations = (rows: readonly { operation: string }[]): string[] => rows.map((row) => row.operation);

void test("R7: el modo all devuelve la matriz entera y por defecto es all", () => {
    assert.deepEqual(operations(selectRows("all")), operations(BOLA_ROWS));
    assert.equal(sampleMode({}), "all");
    assert.deepEqual(operations(currentRows({})), operations(BOLA_ROWS));
});

void test("R7: el modo family cubre cada recurso, metodo, perfil de expectativas, clase y portador de la matriz", () => {
    const sample = selectRows("family");
    assert.deepEqual([...coverageOf(sample)].sort(), [...coverageOf(BOLA_ROWS)].sort());
    assert.ok(sample.length >= 20, `muestra de solo ${String(sample.length)} filas`);
    assert.ok(
        sample.length < BOLA_ROWS.length / 2,
        `la muestra tiene ${String(sample.length)} de ${String(BOLA_ROWS.length)}`,
    );
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        assert.ok(
            sample.some((row) => row.operation.startsWith(`${method} `)),
            method,
        );
    }
    assert.deepEqual(new Set(sample.map(segmentOf)), new Set(BOLA_ROWS.map(segmentOf)));
});

void test("R7: la muestra es determinista y conserva el orden de la matriz", () => {
    assert.deepEqual(operations(selectRows("family")), operations(selectRows("family")));
    const order = operations(BOLA_ROWS);
    const positions = operations(selectRows("family")).map((operation) => order.indexOf(operation));
    assert.deepEqual(
        positions,
        [...positions].sort((a, b) => a - b),
    );
});

void test("R7: las filas de un recurso cuyo fuente cambio entran siempre en la muestra", () => {
    const base = new Set(operations(selectRows("family")));
    const touched = rowsTouchedBy(
        ["src/presentation/routes/fake-routes.ts"],
        BOLA_ROWS,
        () => 'router.get("/contactos/:id")',
    );
    assert.ok(touched.length >= 2);
    assert.ok(touched.every((row) => segmentOf(row) === "contactos"));
    const widened = new Set(operations(selectRows("family", BOLA_ROWS, touched)));
    for (const row of touched) assert.ok(widened.has(row.operation), row.operation);
    assert.ok(widened.size > base.size);
    assert.deepEqual(rowsTouchedBy(["no-existe.ts"], BOLA_ROWS), []);
});

void test("R7: BOLA_SAMPLE y BOLA_CHANGED se leen del entorno y un valor invalido se rechaza", () => {
    assert.equal(sampleMode({ BOLA_SAMPLE: "family" }), "family");
    assert.throws(() => sampleMode({ BOLA_SAMPLE: "algunas" }), /BOLA_SAMPLE/);
    assert.deepEqual(changedFilesOf({ BOLA_CHANGED: "a.ts, b.ts,," }), ["a.ts", "b.ts"]);
    assert.deepEqual(changedFilesOf({}), []);
});

void test("R8: los fragmentos cubren exactamente BOLA_ROWS x ACTORS sin huecos ni solapes", () => {
    for (const rows of [selectRows("all"), selectRows("family")]) {
        const cells = Array.from({ length: SHARD_COUNT }, (_, index) => shardRows(rows, index, SHARD_COUNT)).flatMap(
            (shard) => shard.flatMap((row) => ACTORS.map((actor) => `${row.operation} ${actor}`)),
        );
        assert.equal(cells.length, new Set(cells).size, "celdas repetidas entre fragmentos");
        assert.deepEqual(
            [...cells].sort(),
            rows.flatMap((row) => ACTORS.map((actor) => `${row.operation} ${actor}`)).sort(),
        );
    }
});

void test("R8: hay un archivo por fragmento en memoria y en PostgreSQL y el indice sale del nombre", () => {
    const expected = Array.from({ length: SHARD_COUNT }, (_, index) => String(index));
    const indexesIn = (dir: string, suffix: string): string[] =>
        readdirSync(dir)
            .flatMap((name) => (name.startsWith("bola-matrix-shard-") && name.endsWith(suffix) ? [name] : []))
            .map((name) => String(shardIndexOf(name)))
            .sort();
    assert.deepEqual(indexesIn(import.meta.dirname, ".test.ts"), [...expected].sort());
    assert.deepEqual(indexesIn(join(import.meta.dirname, "integration"), ".itest.ts"), [...expected].sort());
    assert.throws(() => shardIndexOf("tests/bola-matrix.test.ts"), /fragmento/);
    assert.throws(() => shardRows(BOLA_ROWS, SHARD_COUNT, SHARD_COUNT), /no valido/);
});

void test("R7: la suma de los pisos de efectos de los fragmentos no baja de los de la matriz completa y es cero en la muestra", () => {
    const floors = Array.from({ length: SHARD_COUNT }, (_, index) =>
        effectFloorsFor(shardRows(BOLA_ROWS, index, SHARD_COUNT), "all"),
    );
    const denied = floors.reduce((total, floor) => total + floor.denied, 0);
    const changed = floors.reduce((total, floor) => total + floor.changed, 0);
    assert.ok(denied > 100, `celdas denegadas medidas: ${String(denied)}`);
    assert.ok(changed >= 20, `operaciones de escritura con exito medidas: ${String(changed)}`);
    assert.equal(effectFloorsFor(BOLA_ROWS, "all").denied, denied);
    assert.deepEqual(effectFloorsFor(BOLA_ROWS, "family"), { denied: 0, changed: 0 });
});
