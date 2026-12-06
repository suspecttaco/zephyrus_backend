import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("../scripts/backup/pg-backup.sh", import.meta.url).pathname;

function run(args: string[], env: Record<string, string>) {
    const result = spawnSync("sh", [SCRIPT, ...args], {
        env: { PATH: process.env.PATH ?? "", ...env },
        encoding: "utf8",
    });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

function stamp(day: number): string {
    return `zephyrus-202611${String(day).padStart(2, "0")}T030000Z.dump`;
}

function touchAgo(path: string, seconds: number): void {
    const when = new Date(Date.now() - seconds * 1000);
    utimesSync(path, when, when);
}

void describe("pg-backup.sh sin base de datos", () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "pg-backup-script-"));
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    void test("R3: BACKUP_RETENTION_COUNT fuera de rango o no numerico sale con 2 y no ejecuta nada", () => {
        for (const value of ["0", "366", "-1", "abc", "", "3.5", "007"]) {
            const result = run(["prune"], { BACKUP_DIR: dir, BACKUP_RETENTION_COUNT: value });
            assert.equal(result.code, 2, `count=${value}`);
            assert.match(result.out, /BACKUP_RETENTION_COUNT/, `count=${value}`);
        }
    });

    void test("R3: BACKUP_INTERVAL_SECONDS fuera de 60..604800 sale con 2", () => {
        for (const value of ["59", "604801", "x", "-60", ""]) {
            const result = run(["health"], { BACKUP_DIR: dir, BACKUP_INTERVAL_SECONDS: value });
            assert.equal(result.code, 2, `interval=${value}`);
            assert.match(result.out, /BACKUP_INTERVAL_SECONDS/, `interval=${value}`);
        }
    });

    void test("R3: la validacion ocurre antes de tocar el directorio", () => {
        const target = join(dir, "no-creado");
        const result = run(["once"], { BACKUP_DIR: target, BACKUP_RETENTION_COUNT: "0" });
        assert.equal(result.code, 2);
        assert.equal(existsSync(target), false);
    });

    void test("subcomando desconocido o ausente sale con 2", () => {
        assert.equal(run(["explotar"], { BACKUP_DIR: dir }).code, 2);
        assert.equal(run([], { BACKUP_DIR: dir }).code, 2);
    });

    void test("R3: prune con 10 respaldos y count=3 conserva los 3 sellos mayores y no toca archivos ajenos", () => {
        const backups = Array.from({ length: 10 }, (_, index) => stamp(index + 1));
        for (const name of backups) writeFileSync(join(dir, name), "x");
        const foreign = ["notas.txt", "zephyrus-20261101.dump", "zephyrus-20261101T030000Z.dump.bak", ".started"];
        const inFlight = ".zephyrus-20261111T030000Z.tmp";
        for (const name of [...foreign, inFlight]) writeFileSync(join(dir, name), "x");

        const result = run(["prune"], { BACKUP_DIR: dir, BACKUP_RETENTION_COUNT: "3" });

        assert.equal(result.code, 0);
        assert.match(result.out, /prune removed 7/);
        const left = readdirSync(dir).sort();
        assert.deepEqual(left, [...backups.slice(7), ...foreign, inFlight].sort());
    });

    void test("R3: prune limpia temporales huerfanos de mas de un dia y conserva los recientes", () => {
        const stale = join(dir, ".zephyrus-20261101T030000Z.tmp");
        const fresh = join(dir, ".zephyrus-20261102T030000Z.tmp");
        writeFileSync(stale, "x");
        writeFileSync(fresh, "x");
        touchAgo(stale, 2 * 86400);
        const result = run(["prune"], { BACKUP_DIR: dir, BACKUP_RETENTION_COUNT: "7" });
        assert.equal(result.code, 0);
        assert.equal(existsSync(stale), false);
        assert.equal(existsSync(fresh), true);
    });

    void test("R3: prune sin excedente no borra nada y reporta 0", () => {
        for (const name of [stamp(1), stamp(2)]) writeFileSync(join(dir, name), "x");
        const result = run(["prune"], { BACKUP_DIR: dir, BACKUP_RETENTION_COUNT: "7" });
        assert.equal(result.code, 0);
        assert.match(result.out, /prune removed 0/);
        assert.equal(readdirSync(dir).length, 2);
    });

    void test("R8: health sale con 0 si el respaldo mas reciente es menor de 2 intervalos", () => {
        const file = join(dir, stamp(1));
        writeFileSync(file, "x");
        touchAgo(file, 100);
        assert.equal(run(["health"], { BACKUP_DIR: dir, BACKUP_INTERVAL_SECONDS: "60" }).code, 0);
    });

    void test("R8: health sale con 1 si el respaldo mas reciente supera 2 intervalos", () => {
        const file = join(dir, stamp(1));
        writeFileSync(file, "x");
        touchAgo(file, 130);
        const result = run(["health"], { BACKUP_DIR: dir, BACKUP_INTERVAL_SECONDS: "60" });
        assert.equal(result.code, 1);
        assert.match(result.out, /stale/);
    });

    void test("R8: health usa el respaldo mas reciente por sello, no el mas reciente por mtime", () => {
        const newest = join(dir, stamp(2));
        const older = join(dir, stamp(1));
        writeFileSync(newest, "x");
        writeFileSync(older, "x");
        touchAgo(newest, 10);
        touchAgo(older, 100000);
        assert.equal(run(["health"], { BACKUP_DIR: dir, BACKUP_INTERVAL_SECONDS: "60" }).code, 0);
    });

    void test("R8: sin respaldos health es sano dentro de un intervalo desde .started y rojo despues", () => {
        const env = { BACKUP_DIR: dir, BACKUP_INTERVAL_SECONDS: "60" };
        assert.equal(run(["health"], env).code, 1);

        const started = join(dir, ".started");
        writeFileSync(started, "x");
        touchAgo(started, 10);
        assert.equal(run(["health"], env).code, 0);

        touchAgo(started, 120);
        assert.equal(run(["health"], env).code, 1);
    });

    void test("R8: health ignora archivos vacios", () => {
        writeFileSync(join(dir, stamp(1)), "");
        assert.equal(run(["health"], { BACKUP_DIR: dir, BACKUP_INTERVAL_SECONDS: "60" }).code, 1);
    });

    void test("verify de un archivo inexistente sale con 4", () => {
        const result = run(["verify", join(dir, "no-existe.dump")], { BACKUP_DIR: dir });
        assert.equal(result.code, 4);
    });

    void test("restore con nombre de base invalido sale con 2 antes de tocar nada", () => {
        const file = join(dir, stamp(1));
        writeFileSync(file, "x");
        for (const name of ["Mayus", "1abc", "a-b", "a;drop", ""]) {
            const result = run(["restore", file, name], { BACKUP_DIR: dir, PGDATABASE: "live_db" });
            assert.equal(result.code, 2, `base=${name}`);
        }
    });

    void test("restore sobre PGDATABASE sin BACKUP_ALLOW_OVERWRITE sale con 3", () => {
        const file = join(dir, stamp(1));
        writeFileSync(file, "x");
        const result = run(["restore", file, "live_db"], { BACKUP_DIR: dir, PGDATABASE: "live_db" });
        assert.equal(result.code, 3);
    });
});
