import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../src/domain/entities/account.js";
import { AccountType } from "../src/domain/enums.js";
import type { Reply } from "./support/entities-support.js";
import { seedCard, seedDebit, seedMovement, withCycleWorld } from "./support/statement-cycle-world.js";

const cycle = (accountId: string, query = ""): string => `/api/v1/cuentas/${accountId}/ciclos${query}`;
const text = (reply: Reply): string => JSON.stringify(reply.body);

void test("R13: sin token responde 401", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const card = await seedCard(app.repos, ana.user.id);
        assert.equal((await app.call("GET", cycle(card.id))).status, 401);
    });
});

void test("R13: el lector global lee el ciclo de su propia tarjeta con 200 y no-store", async () => {
    await withCycleWorld(async ({ app, lector }) => {
        const card = await seedCard(app.repos, lector.user.id);
        const reply = await app.call("GET", cycle(card.id), lector);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
    });
});

void test("R13: una tarjeta ajena, inexistente o mal formada responde el mismo 404, tambien al administrador global", async () => {
    await withCycleWorld(async ({ app, ana, beto, admin }) => {
        const victim = await seedCard(app.repos, beto.user.id, { name: "Victima" });
        await seedMovement(app.repos, { accountId: victim.id, date: "2026-12-01T18:00:00.000Z" });
        const before = text(await app.call("GET", cycle(victim.id), beto));

        const stranger = await app.call("GET", cycle(victim.id), ana);
        const asAdmin = await app.call("GET", cycle(victim.id), admin);
        const ghost = await app.call("GET", cycle(randomUUID()), ana);
        const malformed = await app.call("GET", cycle("no-es-un-uuid"), ana);
        await seedMovement(app.repos, { accountId: victim.id, date: "2026-12-02T18:00:00.000Z", cents: 77_777 });
        const changed = await app.call("GET", cycle(victim.id), ana);

        for (const reply of [stranger, asAdmin, ghost, malformed, changed]) {
            assert.equal(reply.status, 404);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.equal(text(reply), text(stranger));
        }
        assert.ok(!text(stranger).includes("Victima"));
        assert.notEqual(text(await app.call("GET", cycle(victim.id), beto)), before);
    });
});

void test("R13: una cuenta propia DEBIT o CREDIT sin corte responde 409 y una ajena DEBIT sigue siendo 404", async () => {
    await withCycleWorld(async ({ app, ana, beto }) => {
        const debit = await seedDebit(app.repos, ana.user.id);
        const bare = Account.create({
            id: randomUUID(),
            userId: ana.user.id,
            name: "Sin corte",
            type: AccountType.CREDIT,
            creditLimitInCents: 100_000,
        });
        await app.repos.accountRepository.save(bare);
        const foreignDebit = await seedDebit(app.repos, beto.user.id);
        for (const id of [debit.id, bare.id]) {
            const reply = await app.call("GET", cycle(id), ana);
            assert.equal(reply.status, 409);
            assert.equal((reply.body.error as { code: string }).code, "conflict");
        }
        assert.equal((await app.call("GET", cycle(foreignDebit.id), ana)).status, 404);
    });
});

void test("R13: el orden de comprobacion es 400 de consulta, 404, 409 y 400 del ciclo", async () => {
    await withCycleWorld(async ({ app, ana, beto }) => {
        const card = await seedCard(app.repos, ana.user.id);
        const debit = await seedDebit(app.repos, ana.user.id);
        const victim = await seedCard(app.repos, beto.user.id);
        assert.equal((await app.call("GET", cycle(victim.id, "?limit=0"), ana)).status, 400);
        assert.equal((await app.call("GET", cycle(victim.id, "?cutOffDate=2026-12-14"), ana)).status, 404);
        assert.equal((await app.call("GET", cycle(debit.id, "?cutOffDate=2026-12-14"), ana)).status, 409);
        const notCutOff = await app.call("GET", cycle(card.id, "?cutOffDate=2026-12-14"), ana);
        assert.equal(notCutOff.status, 400);
        assert.deepEqual((notCutOff.body.error as { details: unknown }).details, [
            { field: "cutOffDate", message: "cutOffDate must be a cut-off date of the account" },
        ]);
        assert.equal((await app.call("GET", cycle(card.id, "?nope=1"), ana)).status, 400);
    });
});

void test("R13: los demas metodos responden 405 con Allow GET, HEAD", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const card = await seedCard(app.repos, ana.user.id);
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, cycle(card.id), ana, {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD", method);
        }
    });
});
