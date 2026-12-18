import { test } from "node:test";
import assert from "node:assert/strict";
import { startEntitiesApp } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { MAZATLAN, MEXICO_CITY } from "./support/time-zone-world.js";

async function withReports(
    run: (world: Awaited<ReturnType<typeof reportsHttpWorld>>) => Promise<void>,
    now = new Date("2026-12-01T06:30:00Z"),
): Promise<void> {
    const app = await startEntitiesApp({ now: () => now });
    try {
        await run(await reportsHttpWorld(app));
    } finally {
        await app.close();
    }
}

const setZone = async (world: Awaited<ReturnType<typeof reportsHttpWorld>>, who: typeof world.ana, zone: string) => {
    const reply = await world.app.call("PATCH", `/api/v1/usuarios/${who.user.id}/preferencias`, who, {
        timeZone: zone,
    });
    assert.equal(reply.status, 200);
};

const fileName = (headers: Headers): string =>
    /filename="([^"]+)"/.exec(headers.get("content-disposition") ?? "")?.[1] ?? "";

void test("N81 R12: el nombre del archivo exportado usa el primer y ultimo dia incluido en la zona del solicitante", async () => {
    await withReports(async (world) => {
        await setZone(world, world.ana, MAZATLAN);
        await setZone(world, world.beto, MEXICO_CITY);
        for (const format of ["csv", "excel", "pdf"] as const) {
            const mine = await world.download(format, world.ana, "mes=2026-12");
            const theirs = await world.download(format, world.beto, "mes=2026-12");
            assert.equal(mine.status, 200, format);
            const extension = format === "excel" ? "xlsx" : format;
            assert.equal(fileName(mine.headers), `reporte-ejecutivo-20261201-20261231.${extension}`);
            assert.equal(fileName(theirs.headers), `reporte-ejecutivo-20261201-20261231.${extension}`);
        }
        const rangeA = await world.download("csv", world.ana, "from=2026-12-01T06:30:00Z&to=2026-12-02T06:30:00Z");
        const rangeB = await world.download("csv", world.beto, "from=2026-12-01T06:30:00Z&to=2026-12-02T06:30:00Z");
        assert.equal(fileName(rangeA.headers), "reporte-ejecutivo-20261130-20261201.csv");
        assert.equal(fileName(rangeB.headers), "reporte-ejecutivo-20261201-20261202.csv");
    });
});

void test("N81 R12: el CSV rotula la zona del usuario en Generado y en las fechas de periodo", async () => {
    await withReports(async (world) => {
        await setZone(world, world.ana, MAZATLAN);
        const mine = Buffer.from((await world.download("csv", world.ana, "mes=2026-11")).bytes).toString("utf8");
        const theirs = Buffer.from((await world.download("csv", world.beto, "mes=2026-11")).bytes).toString("utf8");
        assert.match(mine, /Generado[^\n]*30\/11\/2026 23:30 \(America\/Mazatlan\)/);
        assert.match(theirs, /Generado[^\n]*01\/12\/2026 00:30 \(America\/Mexico_City\)/);
        assert.match(mine, /01\/11\/2026 al 30\/11\/2026/);
    });
});

void test("N81 R12: cambiar la zona entre dos descargas del mismo periodo no reutiliza el archivo de la otra zona", async () => {
    await withReports(async (world) => {
        const before = Buffer.from((await world.download("csv", world.ana, "mes=2026-11")).bytes).toString("utf8");
        await setZone(world, world.ana, MAZATLAN);
        const after = Buffer.from((await world.download("csv", world.ana, "mes=2026-11")).bytes).toString("utf8");
        assert.match(before, /\(America\/Mexico_City\)/);
        assert.match(after, /\(America\/Mazatlan\)/);
    });
});
