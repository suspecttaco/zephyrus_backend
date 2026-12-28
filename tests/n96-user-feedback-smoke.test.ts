import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "./support/entities-support.js";
import { withFeedbackWorld } from "./support/feedback-support.js";

void test("A1: un usuario envía un comentario y el administrador lo lee y lo marca leído y resuelto", async () => {
    await withFeedbackWorld(async ({ ana, admin, send, list, mark }) => {
        const sent = await send(ana, {
            type: "BUG",
            message: "Al guardar el gasto no pasa nada",
            page: "/cuentas",
            appVersion: "2.0.0",
        });
        assert.equal(sent.status, 201);
        const id = String(sent.body.id);

        const inbox = await list(admin, "estado=NEW");
        assert.equal(inbox.body.total, 1);
        assert.deepEqual(
            rows(inbox.body).map((row) => [row.id, row.message, row.page]),
            [[id, "Al guardar el gasto no pasa nada", "/cuentas"]],
        );

        assert.equal((await mark(admin, id, { status: "READ" })).body.status, "READ");
        assert.equal((await mark(admin, id, { status: "RESOLVED" })).body.status, "RESOLVED");
        assert.equal((await list(admin, "estado=NEW")).body.total, 0);
        assert.equal((await list(admin, "estado=RESOLVED")).body.total, 1);
    });
});
