import { test } from "node:test";
import assert from "node:assert/strict";
import { withDashboardWorld } from "./support/dashboard-world.js";

type Row = Record<string, unknown>;

void test("R15: no token or a forged token is 401 and a global reader reads 200", async () => {
    await withDashboardWorld(async (w) => {
        assert.equal((await w.get(undefined)).status, 401);
        const forged = await fetch(`${w.app.baseURL}/api/v1/tablero`, { headers: { authorization: "Bearer nope" } });
        assert.equal(forged.status, 401);
        await w.debit(w.reader, 700);
        const reply = await w.get(w.reader);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.equal((reply.body.accounts as Row).assetsInCents, 700);
    });
});

void test("R15: the global admin sees only their own accounts, households and contacts", async () => {
    await withDashboardWorld(async (w) => {
        await w.designExample();
        await w.debit(w.admin, 123);
        const body = await w.board(w.admin);
        assert.equal((body.accounts as Row).assetsInCents, 123);
        assert.deepEqual((body.owes as Row).households, []);
        assert.deepEqual((body.owes as Row).persons, []);
        assert.deepEqual((body.owed as Row).persons, []);
        assert.equal((body.owed as Row).personalDebtsInCents, 0);
        assert.deepEqual(body.recentMovements, []);
        assert.deepEqual((body.upcoming as Row).items, []);
    });
});

void test("R15: other users' data never alters the totals and the victim's board stays intact", async () => {
    await withDashboardWorld(async (w) => {
        await w.designExample();
        const before = await w.board(w.ana);
        const betoBefore = await w.board(w.beto);

        const cash = await w.debit(w.beto, 5_000_000, "Caja");
        const card = await w.card(w.beto, { name: "Tarjeta de Beto", debtInCents: 400_000 });
        await w.purchase(w.beto, card);
        const contact = await w.contact(w.beto, "Contacto de Beto");
        await w.personalDebt(w.beto, contact, cash.id, 99_000);
        await w.expense(w.carla, [
            [w.beto, 12_000],
            [w.carla, 12_000],
        ]);

        assert.deepEqual(await w.board(w.ana), before);
        const betoAfter = await w.board(w.beto);
        assert.notDeepEqual(betoAfter, betoBefore);
        assert.equal(JSON.stringify(await w.board(w.ana)).includes("Contacto de Beto"), false);
    });
});

void test("R15: a household the user is no longer a member of disappears from every block", async () => {
    await withDashboardWorld(async (w) => {
        await w.designExample();
        assert.equal(((await w.board(w.beto)).owes as Row).households instanceof Array, true);
        await w.repos.groupMembershipRepository.remove(w.group.id, w.ana.user.id);
        const body = await w.board(w.ana);
        assert.deepEqual((body.owes as Row).households, []);
        assert.deepEqual((body.owed as Row).households, []);
        assert.deepEqual(
            ((body.owed as Row).persons as Row[]).map((p) => p.kind),
            ["CONTACT"],
        );
        assert.deepEqual((body.owes as Row).persons, []);
        assert.equal(
            ((body.upcoming as Row).items as Row[]).some((item) => item.kind === "DEBT"),
            false,
        );
    });
});

void test("R15: other methods answer 405 with Allow GET, HEAD, and HEAD itself works", async () => {
    await withDashboardWorld(async (w) => {
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await w.app.call(method, "/api/v1/tablero", w.ana, {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD");
        }
        const head = await fetch(`${w.app.baseURL}/api/v1/tablero`, {
            method: "HEAD",
            headers: { authorization: `Bearer ${w.ana.token}` },
        });
        assert.equal(head.status, 200);
    });
});
