import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccountType } from "../src/domain/enums.js";
import type { Body, Reply } from "./support/entities-support.js";
import { INSTALLMENT_PURCHASES } from "./support/installment-http.js";
import { withPostingDateWorld } from "./support/posting-date-http.js";

const errorOf = (reply: Reply) => reply.body.error as { code: string; details?: Body[] };

const fieldOf = (reply: Reply): unknown => errorOf(reply).details?.[0]?.field;

void test("R2, R3, R18: fuera de rango o mal formada responde 400 en el campo y sin escrituras", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        for (const postedDate of ["2026-11-24", "2027-01-25", "25/12/2026", "2026-13-01", "0000-01-01", 5]) {
            for (const reply of [
                await w.create(w.ana, card.id, { postedDate }),
                await w.previewNew(w.ana, card.id, { postedDate }),
            ]) {
                assert.equal(reply.status, 400, String(postedDate));
                assert.equal(errorOf(reply).code, "invalid_request");
                assert.equal(fieldOf(reply), "postedDate");
            }
        }
        assert.equal((await w.list(w.ana, card.id)).body.total, 0);
        for (const postedDate of ["2026-11-25", "2027-01-24"]) {
            assert.equal((await w.create(w.ana, card.id, { postedDate })).status, 201, postedDate);
        }
    });
});

void test("R4, R13: el cuerpo de la ruta es estricto y obligatorio y aplica el mismo rango", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        const purchase = await w.purchase(card.id);
        const id = String(purchase.id);
        for (const send of [w.change, w.preview]) {
            for (const body of [{}, { postedDate: "2026-12-20", extra: 1 }, { postedDate: "2026-11-24" }]) {
                const reply = await send(w.ana, id, body);
                assert.equal(reply.status, 400, JSON.stringify(body));
            }
            assert.equal(fieldOf(await send(w.ana, id, { postedDate: "2027-01-25" })), "postedDate");
            const empty = await send(w.ana, id, { postedDate: null });
            assert.equal(empty.status, 200);
            assert.equal(empty.headers.get("cache-control"), "no-store");
        }
    });
});

void test("R8: cancelada, adelantada y sin corte responden 409 con el motivo; la sin corte 422 al registrar", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        const cancelled = await w.purchase(card.id);
        await w.cancel(w.ana, String(cancelled.id), {});
        const advanced = await w.purchase(card.id);
        await w.advance(w.ana, String(advanced.id), { amountInCents: 500 });
        const noCut = await w.cycleCard(w.ana, undefined, null);
        const plain = await w.purchase(noCut.id);
        for (const [purchase, message] of [
            [cancelled, "the purchase is cancelled"],
            [advanced, "the purchase has advanced installments"],
            [plain, "the card has no cut-off day"],
        ] as const) {
            for (const send of [w.change, w.preview]) {
                const reply = await send(w.ana, String(purchase.id), { postedDate: "2026-12-10" });
                assert.equal(reply.status, 409, message);
                assert.deepEqual(errorOf(reply).details, [{ field: "installmentPurchase", message }]);
            }
        }
        for (const reply of [
            await w.create(w.ana, noCut.id, { postedDate: "2026-12-25" }),
            await w.previewNew(w.ana, noCut.id, { postedDate: "2026-12-25" }),
        ]) {
            assert.equal(reply.status, 422);
        }
        assert.equal((await w.create(w.ana, noCut.id, { postedDate: null })).status, 201);
    });
});

void test("R8, R18: ajena, inexistente y mal formada 404; lector 403, sin token 401 y errores del alta", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        const id = String((await w.purchase(card.id)).id);
        for (const send of [w.change, w.preview]) {
            for (const [who, target] of [
                [w.beto, id],
                [w.admin, id],
                [w.ana, randomUUID()],
                [w.ana, "no-es-uuid"],
            ] as const) {
                const reply = await send(who, target, { postedDate: "2026-12-20" });
                assert.equal(reply.status, 404, target);
            }
            assert.equal((await send(w.lector, id, { postedDate: null })).status, 403);
            assert.equal((await send(undefined, id, { postedDate: null })).status, 401);
        }
        assert.equal((await w.previewNew(w.beto, card.id)).status, 422);
        const debit = await w.card(w.ana, 1, AccountType.DEBIT);
        assert.equal((await w.previewNew(w.ana, debit.id)).status, 422);
        const tooBig = await w.previewNew(w.ana, card.id, {
            totalAmountInCents: 6_000_000,
            monthlyPaymentInCents: 1_000_000,
        });
        assert.equal(tooBig.status, 409);
        assert.equal(errorOf(tooBig).code, "credit_limit_exceeded");
        assert.equal((await w.app.call("GET", `${INSTALLMENT_PURCHASES}/simular`, w.ana)).status, 405);
    });
});
