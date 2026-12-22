import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccountType } from "../src/domain/enums.js";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { INSTALLMENT_PURCHASES, withInstallmentWorld } from "./support/installment-http.js";

const day = (year: number, month: number, date: number) => ({ year, month, day: date });
const ids = (body: Body): string[] => rows(body).map((row) => String(row.id));

void test("N83 R1, R5, R7: sin cuenta lista las compras de todas las tarjetas propias con accountName y nada ajeno", async () => {
    await withInstallmentWorld(async (world) => {
        const azul = await world.namedCard(world.ana, "BBVA Azul");
        const nu = await world.namedCard(world.ana, "Nu");
        const oro = await world.namedCard(world.ana, "Visa Oro");
        const debit = await world.namedCard(world.ana, "Nomina", AccountType.DEBIT);
        const theirs = await world.namedCard(world.beto, "Tarjeta de Beto");
        const mine = [
            await world.seedPlan(azul.id, { next: day(2026, 12, 20), at: 1 }),
            await world.seedPlan(azul.id, { next: day(2026, 12, 21), at: 2 }),
            await world.seedPlan(nu.id, { next: day(2026, 12, 22), at: 3 }),
            await world.seedPlan(nu.id, { next: day(2026, 12, 23), at: 4 }),
            await world.seedPlan(oro.id, { next: day(2026, 12, 24), at: 5 }),
        ];
        const foreign = await world.seedPlan(theirs.id, { next: day(2026, 12, 20), at: 6 });

        const reply = await world.listAll(world.ana);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.equal(reply.body.total, 5);
        assert.deepEqual(new Set(ids(reply.body)), new Set(mine.map((plan) => plan.id)));
        const names = new Map([
            [azul.id, "BBVA Azul"],
            [nu.id, "Nu"],
            [oro.id, "Visa Oro"],
        ]);
        for (const row of rows(reply.body)) assert.equal(row.accountName, names.get(String(row.accountId)));
        const text = JSON.stringify(reply.body);
        assert.ok(!text.includes(foreign.id) && !text.includes(theirs.id) && !text.includes(debit.id));

        const others = await world.listAll(world.beto);
        assert.deepEqual(ids(others.body), [foreign.id]);
        assert.equal(rows(others.body)[0].accountName, "Tarjeta de Beto");
    });
});

void test("N83 R1, R7: sin tarjetas propias la respuesta es 200 vacia, tambien para el administrador global y el lector", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.namedCard(world.beto, "Ajena");
        await world.seedPlan(card.id, { next: day(2026, 12, 20) });
        for (const who of [world.ana, world.admin, world.lector]) {
            const reply = await world.listAll(who);
            assert.equal(reply.status, 200);
            assert.deepEqual(reply.body, { data: [], page: 1, limit: 20, total: 0, totalPages: 0 });
        }
    });
});

void test("N83 R2: 45 compras de 4 tarjetas se paginan en 20, 20 y 5 sin repetir ni omitir y los limites no cambian", async () => {
    await withInstallmentWorld(async (world) => {
        const cards = [];
        for (const name of ["A", "B", "C", "D"]) cards.push(await world.namedCard(world.ana, name));
        const all: string[] = [];
        for (let index = 0; index < 45; index += 1) {
            const plan = await world.seedPlan(cards[index % 4].id, { next: day(2027, 1, 1 + (index % 28)), at: index });
            all.push(plan.id);
        }
        const seen: string[] = [];
        const sizes: number[] = [];
        for (const page of [1, 2, 3]) {
            const reply = await world.listAll(world.ana, `page=${String(page)}&limit=20`);
            assert.equal(reply.status, 200);
            assert.deepEqual(
                [reply.body.page, reply.body.limit, reply.body.total, reply.body.totalPages],
                [page, 20, 45, 3],
            );
            sizes.push(rows(reply.body).length);
            seen.push(...ids(reply.body));
        }
        assert.deepEqual(sizes, [20, 20, 5]);
        assert.equal(new Set(seen).size, 45);
        assert.deepEqual(new Set(seen), new Set(all));
        assert.deepEqual((await world.listAll(world.ana, "limit=101")).status, 400);
        assert.equal((await world.listAll(world.ana, "page=0")).status, 400);
    });
});

void test("N83 R3: activa=true devuelve solo vigentes, activa=false solo liquidadas o canceladas y total refleja cada filtro", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.namedCard(world.ana, "Unica");
        const other = await world.namedCard(world.ana, "Otra");
        await world.seedPlan(card.id, { next: day(2027, 1, 6), at: 1 });
        await world.seedPlan(other.id, { next: day(2027, 1, 7), at: 2 });
        await world.seedPlan(card.id, { next: null, state: "SETTLED", at: 3 });
        await world.seedPlan(other.id, { next: null, state: "CANCELLED", paidInstallments: 2, at: 4 });
        const active = await world.listAll(world.ana, "activa=true");
        assert.equal(active.body.total, 2);
        assert.deepEqual([...new Set(rows(active.body).map((row) => row.status))], ["ACTIVE"]);
        const finished = await world.listAll(world.ana, "activa=false");
        assert.equal(finished.body.total, 2);
        assert.deepEqual(
            rows(finished.body)
                .map((row) => row.status)
                .sort(),
            ["CANCELLED", "SETTLED"],
        );
        assert.equal((await world.listAll(world.ana)).body.total, 4);
    });
});

void test("N83 R4: sortBy=nextChargeDate asc da 6, 18 (alta mas antigua), 18 y la liquidada al final; desc es el inverso y paginar de a 1 lo recupera", async () => {
    await withInstallmentWorld(async (world) => {
        const a = await world.namedCard(world.ana, "A");
        const b = await world.namedCard(world.ana, "B");
        const six = await world.seedPlan(a.id, { next: day(2027, 1, 6), at: 3 });
        const eighteenOlder = await world.seedPlan(b.id, { next: day(2027, 1, 18), at: 1 });
        const eighteenNewer = await world.seedPlan(a.id, { next: day(2027, 1, 18), at: 2 });
        const settled = await world.seedPlan(b.id, { next: null, state: "SETTLED", at: 4 });
        const expected = [six.id, eighteenOlder.id, eighteenNewer.id, settled.id];
        const asc = await world.listAll(world.ana, "sortBy=nextChargeDate&order=asc");
        assert.deepEqual(ids(asc.body), expected);
        const desc = await world.listAll(world.ana, "sortBy=nextChargeDate&order=desc");
        assert.deepEqual(ids(desc.body), [...expected].reverse());
        const walked: string[] = [];
        for (let page = 1; page <= 4; page += 1) {
            const reply = await world.listAll(
                world.ana,
                `sortBy=nextChargeDate&order=asc&limit=1&page=${String(page)}`,
            );
            walked.push(...ids(reply.body));
        }
        assert.deepEqual(walked, expected);
        const byDefault = await world.listAll(world.ana);
        assert.deepEqual(ids(byDefault.body), [settled.id, six.id, eighteenNewer.id, eighteenOlder.id]);
    });
});

void test("N83 R6: con cuenta devuelve lo mismo que el filtro de la vista global, mismos errores y una cuenta propia no credito da lista vacia", async () => {
    await withInstallmentWorld(async (world) => {
        const a = await world.namedCard(world.ana, "A");
        const b = await world.namedCard(world.ana, "B");
        const debit = await world.namedCard(world.ana, "Nomina", AccountType.DEBIT);
        const foreign = await world.namedCard(world.beto, "Ajena");
        for (let index = 0; index < 4; index += 1) {
            await world.seedPlan((index % 2 === 0 ? a : b).id, { next: day(2027, 1, 6 + index), at: index });
        }
        const global = await world.listAll(world.ana);
        const scoped = await world.list(world.ana, a.id);
        assert.equal(scoped.status, 200);
        assert.deepEqual(
            ids(scoped.body),
            rows(global.body)
                .filter((row) => row.accountId === a.id)
                .map((row) => String(row.id)),
        );
        for (const row of rows(scoped.body)) assert.equal(row.accountName, "A");
        const own = await world.list(world.ana, debit.id);
        assert.deepEqual([own.status, own.body.total, rows(own.body).length], [200, 0, 0]);

        const stranger = await world.list(world.ana, foreign.id);
        const ghost = await world.list(world.ana, randomUUID());
        assert.equal(stranger.status, 404);
        assert.equal(ghost.status, 404);
        assert.equal(errorCode(stranger), errorCode(ghost));
        assert.deepEqual((stranger.body.error as Body).message, (ghost.body.error as Body).message);
        assert.equal((await world.listAll(world.admin, `cuenta=${a.id}`)).status, 404);
        assert.equal((await world.listAll(world.ana, "cuenta=")).status, 400);
        assert.equal((await world.listAll(world.ana, "cuenta=no-es-uuid")).status, 400);
    });
});

void test("N83 R5: renombrar una tarjeta se refleja en la siguiente lectura y el elemento coincide con el detalle mas accountName", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const created = await world.purchase(card.id);
        await world.pay(world.ana, String(created.id), {});
        await app.repos.accountRepository.save(card.update({ name: "Renombrada" }));
        const detail = await world.get(world.ana, String(created.id));
        const listed = rows((await world.listAll(world.ana)).body);
        assert.equal(listed.length, 1);
        assert.deepEqual(listed[0], { ...detail.body, accountName: "Renombrada" });
        assert.ok(!("accountName" in detail.body));
    });
});

void test("N83 R9: errores de validacion, 401, 405 y no-store con la vista global", async () => {
    await withInstallmentWorld(async (world, app) => {
        for (const query of [
            "limit=0",
            "limit=101",
            "page=0",
            "page=10001",
            "activa=si",
            "sortBy=accountName",
            "order=up",
            "zzExtra=1",
            "estado=ACTIVE",
        ]) {
            const reply = await world.listAll(world.ana, query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
        }
        const anonymous = await world.listAll(undefined);
        assert.equal(anonymous.status, 401);
        const wrong = await app.call("DELETE", INSTALLMENT_PURCHASES, world.ana);
        assert.equal(wrong.status, 405);
        assert.equal(wrong.headers.get("allow"), "GET, HEAD, POST");
        for (const reply of [await world.listAll(world.ana), await world.listAll(world.ana, "limit=0")]) {
            assert.equal(reply.headers.get("cache-control"), "no-store");
        }
    });
});
