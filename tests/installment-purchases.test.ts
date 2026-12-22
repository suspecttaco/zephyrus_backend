import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { AccountType } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body, Reply } from "./support/entities-support.js";
import { INSTALLMENT_PURCHASES, withInstallmentWorld } from "./support/installment-http.js";

// 11 de diciembre de 2026 a mediodia en Ciudad de Mexico; la tarjeta de prueba corta el dia 15.
function clockAt(iso = "2026-12-11T18:00:00Z") {
    let current = new Date(iso);
    return {
        now: () => current,
        set: (next: string): void => {
            current = new Date(next);
        },
    };
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const detailFields = (reply: Reply): string[] =>
    [...new Set(((reply.body.error as Body).details as { field: string }[]).map((detail) => detail.field))].sort();

void test("R1: el 201 de alta trae la forma exacta, no-store, no mueve el saldo y la compra aparece en detalle y listado", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const reply = await world.create(world.ana, card.id, { description: "  Laptop  " });
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "accountId",
            "active",
            "advancedInstallments",
            "createdAt",
            "description",
            "id",
            "monthlyPaymentInCents",
            "nextChargeAmountInCents",
            "nextChargeDate",
            "paidInstallments",
            "partialPaidInCents",
            "remainingDebtInCents",
            "remainingInstallments",
            "startDate",
            "status",
            "totalAmountInCents",
            "totalInstallments",
        ]);
        assert.equal(reply.body.accountId, card.id);
        assert.equal(reply.body.description, "Laptop");
        assert.equal(reply.body.active, true);
        assert.deepEqual([reply.body.paidInstallments, reply.body.advancedInstallments], [0, 0]);
        assert.deepEqual([reply.body.remainingInstallments, reply.body.remainingDebtInCents], [6, 6_000]);
        assert.match(String(reply.body.createdAt), ISO);
        assert.match(String(reply.body.startDate), ISO);

        const id = String(reply.body.id);
        const detail = await world.get(world.ana, id);
        assert.equal(detail.status, 200);
        assert.deepEqual(detail.body, reply.body);
        assert.deepEqual(
            rows((await world.list(world.ana, card.id)).body).map((row) => row.id),
            [id],
        );
        const account = (await world.account(world.ana, card.id)).body;
        assert.equal(account.balanceInCents, 0);
        assert.equal(account.installmentReservedInCents, 6_000);
        assert.equal(account.availableCreditInCents, 994_000);
        assert.equal(reply.body.status, "ACTIVE");
        assert.match(String(reply.body.nextChargeDate), /^\d{4}-\d{2}-\d{2}$/);
    });
});

void test("R2: el alta que cabe justo es 201 y un centavo de mas es 409 sin tocar cuenta ni compras", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card(world.ana, 6_000);
        const tooMuch = await world.create(world.ana, card.id, {
            totalAmountInCents: 6_001,
            monthlyPaymentInCents: 1_001,
        });
        assert.equal(tooMuch.status, 409);
        assert.equal(errorCode(tooMuch), "credit_limit_exceeded");
        assert.equal(rows((await world.list(world.ana, card.id)).body).length, 0);
        const untouched = (await world.account(world.ana, card.id)).body;
        assert.deepEqual([untouched.installmentReservedInCents, untouched.availableCreditInCents], [0, 6_000]);

        assert.equal((await world.create(world.ana, card.id)).status, 201);
        const full = (await world.account(world.ana, card.id)).body;
        assert.deepEqual(
            [full.balanceInCents, full.installmentReservedInCents, full.availableCreditInCents],
            [0, 6_000, 0],
        );
        const second = await world.create(world.ana, card.id, {
            totalAmountInCents: 1_200,
            totalInstallments: 2,
            monthlyPaymentInCents: 600,
        });
        assert.equal(second.status, 409);
        assert.equal(rows((await world.list(world.ana, card.id)).body).length, 1);
    });
});

void test("R2: la reserva usa mensualidad por plazos y no el monto total (techo del cociente)", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const reply = await world.create(world.ana, card.id, {
            totalAmountInCents: 1_000,
            totalInstallments: 3,
            monthlyPaymentInCents: 334,
        });
        assert.equal(reply.status, 201);
        assert.equal((await world.account(world.ana, card.id)).body.installmentReservedInCents, 1_002);
    });
});

void test("R2: una tarjeta ya sobre el limite por datos previos rechaza el alta con 409", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card(world.ana, 5_000);
        await app.repos.accountRepository.save(
            Account.restore({
                id: card.id,
                userId: card.userId,
                name: card.name,
                type: AccountType.CREDIT,
                balance: Money.zero(),
                creditLimit: Money.fromCents(5_000),
                cutOffDay: 15,
                installmentReserved: Money.fromCents(6_000),
                createdAt: card.createdAt,
            }),
        );
        const reply = await world.create(world.ana, card.id, {
            totalAmountInCents: 100,
            monthlyPaymentInCents: 100,
            totalInstallments: 1,
        });
        assert.equal(reply.status, 409);
        assert.equal((await world.account(world.ana, card.id)).body.availableCreditInCents, -1_000);
    });
});

void test("R1: no existen alias en ingles ni /compras-msi: responden 404", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const created = await world.purchase(card.id);
        for (const path of [
            "/api/v1/installment-purchases",
            `/api/v1/installment-purchases/${String(created.id)}`,
            "/api/v1/compras-msi",
            `/api/v1/compras-msi/${String(created.id)}/pagar`,
        ]) {
            assert.equal((await app.call("GET", path, world.ana)).status, 404, path);
            assert.equal((await app.call("POST", path, world.ana, world.purchaseBody(card.id))).status, 404, path);
        }
    });
});

void test("R2: {} autenticado responde 400 con los cinco campos y sin 5xx", async () => {
    await withInstallmentWorld(async (world, app) => {
        const reply = await app.call("POST", INSTALLMENT_PURCHASES, world.ana, {});
        assert.equal(reply.status, 400);
        assert.equal(errorCode(reply), "invalid_request");
        assert.deepEqual(detailFields(reply), [
            "accountId",
            "description",
            "monthlyPaymentInCents",
            "totalAmountInCents",
            "totalInstallments",
        ]);
    });
});

void test("R2: cada tipo de error del alta nombra su campo y no escribe nada", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const cases: [Body, string][] = [
            [{ accountId: "no-uuid" }, "accountId"],
            [{ description: "   " }, "description"],
            [{ totalAmountInCents: 0 }, "totalAmountInCents"],
            [{ totalAmountInCents: "6000" }, "totalAmountInCents"],
            [{ totalInstallments: 0 }, "totalInstallments"],
            [{ totalInstallments: 121 }, "totalInstallments"],
            [{ totalInstallments: 2.5 }, "totalInstallments"],
            [{ monthlyPaymentInCents: -1 }, "monthlyPaymentInCents"],
            [{ monthlyPaymentInCents: 999 }, "monthlyPaymentInCents"],
            [{ extra: true }, "extra"],
        ];
        for (const [overrides, field] of cases) {
            const reply = await world.create(world.ana, card.id, overrides);
            assert.equal(reply.status, 400, JSON.stringify(overrides));
            assert.equal(errorCode(reply), "invalid_request");
            assert.deepEqual(detailFields(reply), [field], JSON.stringify(overrides));
        }
        assert.equal(rows((await world.list(world.ana, card.id)).body).length, 0);
        const missing = await world.app.call("POST", INSTALLMENT_PURCHASES, world.ana, undefined);
        assert.equal(missing.status, 400);
    });
});

void test("R2: la consulta sin cuenta, con cuenta invalida, con claves desconocidas o activa invalida es 400", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        for (const query of [
            "?cuenta=",
            "?cuenta=no-uuid",
            `?cuenta=${card.id}&otro=1`,
            `?cuenta=${card.id}&activa=si`,
            `?cuenta=${card.id}&sortBy=description`,
            `?cuenta=${card.id}&limit=0`,
        ]) {
            const reply = await app.call("GET", `${INSTALLMENT_PURCHASES}${query}`, world.ana);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request");
        }
    });
});

void test("R3, R9: sin token 401 y rol global lector 403 en POST antes de validar", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const created = await world.purchase(card.id);
        const id = String(created.id);
        assert.equal((await world.create(undefined, card.id)).status, 401);
        assert.equal((await world.get(undefined, id)).status, 401);
        assert.equal((await world.list(undefined, card.id)).status, 401);
        assert.equal((await world.pay(undefined, id, {})).status, 401);
        assert.equal((await world.advance(undefined, id, { count: 1 })).status, 401);
        assert.equal((await world.cancel(undefined, id, {})).status, 401);

        assert.equal((await world.create(world.lector, card.id)).status, 403);
        assert.equal((await app.call("POST", INSTALLMENT_PURCHASES, world.lector, {})).status, 403);
        assert.equal((await world.pay(world.lector, id, {})).status, 403);
        assert.equal((await world.advance(world.lector, id, { count: 1 })).status, 403);
        assert.equal((await world.cancel(world.lector, id, {})).status, 403);
    });
});

void test("R3: cuenta ajena, inexistente y la del dueno vista por el administrador global dan el mismo 422", async () => {
    await withInstallmentWorld(async (world) => {
        const mine = await world.card(world.ana);
        const replies = [
            await world.create(world.beto, mine.id),
            await world.create(world.ana, randomUUID()),
            await world.create(world.admin, mine.id),
        ];
        for (const reply of replies) {
            assert.equal(reply.status, 422);
            assert.equal(errorCode(reply), "unprocessable_entity");
        }
        assert.equal(new Set(replies.map((reply) => JSON.stringify(reply.body))).size, 1);
        assert.equal(rows((await world.list(world.ana, mine.id)).body).length, 0);
    });
});

void test("R3: cuentas DEBIT y CASH propias responden 422", async () => {
    await withInstallmentWorld(async (world) => {
        for (const type of [AccountType.DEBIT, AccountType.CASH]) {
            const account = await world.card(world.ana, 0, type);
            const reply = await world.create(world.ana, account.id);
            assert.equal(reply.status, 422, type);
            assert.equal(errorCode(reply), "unprocessable_entity");
        }
    });
});

void test("R5, R8: pagar devuelve 200 con { purchase, movement }, contador 1/N, deuda decreciente y saldo exacto", async () => {
    const clock = clockAt();
    await withInstallmentWorld(
        async (world) => {
            const card = await world.card();
            const created = await world.purchase(card.id, {
                totalAmountInCents: 9_000,
                totalInstallments: 3,
                monthlyPaymentInCents: 3_000,
            });
            const id = String(created.id);
            const reply = await world.pay(world.ana, id, {});
            assert.equal(reply.status, 200);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.deepEqual(Object.keys(reply.body).sort(), ["movement", "purchase"]);
            const purchase = reply.body.purchase as Body;
            assert.deepEqual(
                [purchase.paidInstallments, purchase.remainingInstallments, purchase.remainingDebtInCents],
                [1, 2, 6_000],
            );
            const movement = reply.body.movement as Body;
            assert.equal(movement.type, "EXPENSE");
            assert.equal(movement.amountInCents, 3_000);
            assert.equal(movement.accountId, card.id);
            const account = (await world.account(world.ana, card.id)).body;
            assert.deepEqual(
                [account.balanceInCents, account.installmentReservedInCents, account.availableCreditInCents],
                [3_000, 6_000, 991_000],
            );
            const listed = (await world.movements(world.ana, card.id)).map((row) => row.id);
            assert.deepEqual(listed, [movement.id]);
            assert.deepEqual((await world.get(world.ana, id)).body, purchase);
            assert.equal(purchase.nextChargeDate, "2027-01-15");

            const sameCycle = await world.pay(world.ana, id);
            assert.equal(sameCycle.status, 409);
            assert.equal(errorCode(sameCycle), "conflict");
            assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 3_000);

            clock.set("2026-12-16T18:00:00Z");
            const nextCycle = await world.pay(world.ana, id);
            assert.equal(nextCycle.status, 200);
            assert.equal((nextCycle.body.purchase as Body).paidInstallments, 2);
            assert.equal((nextCycle.body.purchase as Body).nextChargeDate, "2027-02-15");
        },
        { now: clock.now },
    );
});

void test("R5: pagar con campos en el cuerpo es 400 y no cobra nada", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        const reply = await world.pay(world.ana, id, { count: 1 });
        assert.equal(reply.status, 400);
        assert.deepEqual(detailFields(reply), ["count"]);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 0);
    });
});

void test("R5, R12: pagar hasta liquidar deja SETTLED, sin fecha, reserva en 0 y un pago mas responde 409", async () => {
    const clock = clockAt();
    await withInstallmentWorld(
        async (world) => {
            const card = await world.card();
            const id = String((await world.purchase(card.id, { totalAmountInCents: 2_000, totalInstallments: 2 })).id);
            assert.equal((await world.pay(world.ana, id, {})).status, 200);
            clock.set("2026-12-16T18:00:00Z");
            const last = await world.pay(world.ana, id, {});
            assert.equal(last.status, 200);
            const settled = last.body.purchase as Body;
            assert.deepEqual(
                [settled.active, settled.status, settled.nextChargeDate, settled.remainingInstallments],
                [false, "SETTLED", null, 0],
            );
            clock.set("2027-02-16T18:00:00Z");
            const extra = await world.pay(world.ana, id, {});
            assert.equal(extra.status, 409);
            assert.equal(errorCode(extra), "conflict");
            const account = (await world.account(world.ana, card.id)).body;
            assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [2_000, 0]);
        },
        { now: clock.now },
    );
});

void test("R6: adelantar cuesta count mensualidades, sube advancedInstallments y liquidar desactiva la compra", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        const reply = await world.advance(world.ana, id, { count: 4 });
        assert.equal(reply.status, 200);
        const purchase = reply.body.purchase as Body;
        assert.deepEqual([purchase.advancedInstallments, purchase.remainingInstallments], [4, 2]);
        assert.equal((reply.body.movement as Body).amountInCents, 4_000);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 4_000);
        const rest = await world.advance(world.ana, id, { count: 2 });
        assert.equal(rest.status, 200);
        assert.equal((rest.body.purchase as Body).active, false);
    });
});

void test("R6: count 0, 1.5, cadena, negativo, ausente o campo extra es 400 con details", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        const cases: [unknown, string[]][] = [
            [{ count: 0 }, ["count"]],
            [{ count: 1.5 }, ["count"]],
            [{ count: "2" }, ["count"]],
            [{ count: -1 }, ["count"]],
            [{}, ["amountInCents", "count"]],
            [{ count: 1, extra: 1 }, ["extra"]],
        ];
        for (const [body, fields] of cases) {
            const reply = await world.advance(world.ana, id, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual([...detailFields(reply)].sort(), fields);
        }
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 0);
    });
});

void test("R6, R7: count mayor que los pendientes responde 409 y deja compra y cuenta intactas", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const created = await world.purchase(card.id);
        const id = String(created.id);
        const reply = await world.advance(world.ana, id, { count: 7 });
        assert.equal(reply.status, 409);
        assert.equal(errorCode(reply), "conflict");
        assert.deepEqual((await world.get(world.ana, id)).body, created);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 0);
    });
});

void test("R9: ajeno, administrador global, inexistente y mal formado reciben el mismo 404 en consulta, pagar, adelantar y cancelar", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const created = await world.purchase(card.id);
        const id = String(created.id);
        const calls = (who: typeof world.beto, target: string): Promise<Reply>[] => [
            world.get(who, target),
            world.pay(who, target, {}),
            world.advance(who, target, { count: 1 }),
            world.cancel(who, target, {}),
        ];
        const replies = [
            ...(await Promise.all(calls(world.beto, id))),
            ...(await Promise.all(calls(world.admin, id))),
            ...(await Promise.all(calls(world.ana, randomUUID()))),
            ...(await Promise.all(calls(world.ana, "no-es-uuid"))),
        ];
        for (const reply of replies) {
            assert.equal(reply.status, 404);
            assert.equal(errorCode(reply), "not_found");
        }
        assert.equal(new Set(replies.map((reply) => JSON.stringify(reply.body))).size, 1);
        assert.deepEqual((await world.get(world.ana, id)).body, created);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 0);
    });
});

void test("R8: el listado de una cuenta ajena, inexistente o vista por el administrador global es 404", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        for (const [who, target] of [
            [world.beto, card.id],
            [world.admin, card.id],
            [world.ana, randomUUID()],
        ] as const) {
            assert.equal((await world.list(who, target)).status, 404);
        }
    });
});

void test("R8: el listado filtra por activa, ordena, pagina y aisla por cuenta y por usuario", async () => {
    await withInstallmentWorld(async (world) => {
        const first = await world.card();
        const second = await world.card();
        const theirs = await world.card(world.beto);
        const a = await world.purchase(first.id, {
            totalAmountInCents: 1_000,
            totalInstallments: 1,
            monthlyPaymentInCents: 1_000,
        });
        const b = await world.purchase(first.id, {
            totalAmountInCents: 3_000,
            totalInstallments: 1,
            monthlyPaymentInCents: 3_000,
        });
        const c = await world.purchase(first.id, {
            totalAmountInCents: 2_000,
            totalInstallments: 1,
            monthlyPaymentInCents: 2_000,
        });
        await world.purchase(second.id);
        await world.purchase(theirs.id, {}, world.beto);
        await world.cancel(world.ana, String(b.id), {});

        const ids = async (query = "") =>
            rows((await world.list(world.ana, first.id, query)).body).map((row) => row.id);
        assert.deepEqual(await ids(), [c.id, b.id, a.id]);
        assert.deepEqual(await ids("order=asc"), [a.id, b.id, c.id]);
        assert.deepEqual(await ids("sortBy=monthlyPaymentInCents&order=asc"), [a.id, c.id, b.id]);
        assert.deepEqual(await ids("sortBy=totalAmountInCents&order=desc"), [b.id, c.id, a.id]);
        assert.deepEqual((await ids("activa=true")).sort(), [a.id, c.id].sort());
        assert.deepEqual(await ids("activa=false"), [b.id]);

        const page = await world.list(world.ana, first.id, "sortBy=monthlyPaymentInCents&order=asc&page=2&limit=2");
        assert.equal(page.status, 200);
        assert.deepEqual([page.body.page, page.body.limit, page.body.total], [2, 2, 3]);
        assert.deepEqual(
            rows(page.body).map((row) => row.id),
            [b.id],
        );
        assert.equal(page.headers.get("cache-control"), "no-store");
    });
});

void test("R5, R8, R13: tras pagar y adelantar, cuenta, compra y reporte de balance reflejan el cambio y la deuda coincide", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        const group = await app.seedGroup(world.ana.user);
        const debt = async () => {
            const report = await app.call("GET", `/api/v1/reportes/balance?grupo=${group.id}`, world.ana);
            assert.equal(report.status, 200, JSON.stringify(report.body));
            return ((report.body.data as Body).personal as Body).installmentDebtInCents;
        };
        assert.equal(await debt(), 6_000);
        await world.pay(world.ana, id, {});
        assert.equal(await debt(), 5_000);
        await world.advance(world.ana, id, { count: 2 });
        const purchase = (await world.get(world.ana, id)).body;
        assert.equal(purchase.remainingDebtInCents, 3_000);
        assert.equal(await debt(), purchase.remainingDebtInCents);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 3_000);
    });
});

void test("R11: cancelar por la ruta en espanol y por la inglesa da respuestas identicas y 409 si ya esta cancelada", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const viaSpanish = String((await world.purchase(card.id)).id);
        const viaEnglish = String((await world.purchase(card.id)).id);
        for (const id of [viaSpanish, viaEnglish]) {
            await world.pay(world.ana, id, {});
            await world.advance(world.ana, id, { count: 2 });
        }
        const spanish = await world.cancel(world.ana, viaSpanish, {});
        const english = await app.call("POST", `/api/v1/installment-purchases/${viaEnglish}/cancel`, world.ana, {});
        assert.equal(spanish.status, 200);
        assert.equal(english.status, 200);
        assert.equal(spanish.body.active, false);
        const withoutIdentity = (body: Body): Body => ({ ...body, id: "", createdAt: "", startDate: "" });
        assert.deepEqual(withoutIdentity(spanish.body), withoutIdentity(english.body));
        const account = (await world.account(world.ana, card.id)).body;
        assert.deepEqual(
            [account.balanceInCents, account.installmentReservedInCents, account.availableCreditInCents],
            [0, 0, 1_000_000],
        );
        const kinds = (await world.movements(world.ana, card.id)).map((row) => row.type);
        assert.deepEqual(kinds.filter((kind) => kind === "INCOME").length, 2);
        assert.equal(kinds.length, 6);
        assert.equal(spanish.body.status, "CANCELLED");
        assert.equal(spanish.body.nextChargeDate, null);
        assert.equal((await world.cancel(world.ana, viaSpanish, {})).status, 409);
        assert.equal(
            (await app.call("POST", `/api/v1/installment-purchases/${viaEnglish}/cancel`, world.ana, {})).status,
            409,
        );
        assert.equal((await world.cancel(world.beto, viaSpanish, {})).status, 404);
    });
});

void test("R13: 405 con Allow correcto en las cinco rutas, incluidos PUT, PATCH y DELETE", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        const table: [string, string, string[]][] = [
            [INSTALLMENT_PURCHASES, "GET, HEAD, POST", ["PUT", "PATCH", "DELETE"]],
            [`${INSTALLMENT_PURCHASES}/${id}`, "GET, HEAD", ["POST", "PUT", "PATCH", "DELETE"]],
            [`${INSTALLMENT_PURCHASES}/${id}/pagar`, "POST", ["GET", "PUT", "PATCH", "DELETE"]],
            [`${INSTALLMENT_PURCHASES}/${id}/adelantar`, "POST", ["GET", "PUT", "PATCH", "DELETE"]],
            [`${INSTALLMENT_PURCHASES}/${id}/cancelar`, "POST", ["GET", "PUT", "PATCH", "DELETE"]],
        ];
        for (const [path, allow, methods] of table) {
            for (const method of methods) {
                const reply = await app.call(method, path, world.ana, method === "GET" ? undefined : {});
                assert.equal(reply.status, 405, `${method} ${path}`);
                assert.equal(reply.headers.get("allow"), allow, `${method} ${path}`);
                assert.equal(errorCode(reply), "method_not_allowed");
            }
        }
    });
});

void test("R13: todas las rutas responden Cache-Control no-store, tambien en errores", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        const replies = [
            await world.get(world.ana, id),
            await world.list(world.ana, card.id),
            await world.pay(world.ana, id, {}),
            await world.advance(world.ana, id, { count: 1 }),
            await world.cancel(world.ana, id, {}),
            await world.get(world.beto, id),
            await app.call("POST", INSTALLMENT_PURCHASES, world.ana, {}),
        ];
        for (const reply of replies) assert.equal(reply.headers.get("cache-control"), "no-store");
    });
});

void test("R13: en compras a plazos, un cuerpo grande es 413 y una codificacion desconocida es 415", async () => {
    await withInstallmentWorld(
        async (world, app) => {
            const card = await world.card();
            const big = await app.send("POST", INSTALLMENT_PURCHASES, {
                token: world.ana.token,
                rawBody: JSON.stringify({ ...world.purchaseBody(card.id), description: "x".repeat(5000) }),
            });
            assert.equal(big.status, 413);
            const text = await fetch(`${app.baseURL}${INSTALLMENT_PURCHASES}`, {
                method: "POST",
                headers: {
                    authorization: `Bearer ${world.ana.token}`,
                    "content-type": "application/json",
                    "content-encoding": "x-unknown",
                },
                body: JSON.stringify(world.purchaseBody(card.id)),
            });
            assert.equal(text.status, 415);
        },
        { bodyLimitBytes: 1024 },
    );
});

void test("R10: adelantar carga las ultimas mensualidades de la reserva sin cambiar el credito disponible", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        const before = (await world.account(world.ana, card.id)).body;
        const reply = await world.advance(world.ana, id, { count: 2 });
        assert.equal(reply.status, 200);
        assert.equal((reply.body.movement as Body).amountInCents, 2_000);
        const after = (await world.account(world.ana, card.id)).body;
        assert.deepEqual(
            [after.balanceInCents, after.installmentReservedInCents, after.availableCreditInCents],
            [2_000, 4_000, before.availableCreditInCents],
        );
        const purchase = reply.body.purchase as Body;
        assert.deepEqual(
            [purchase.advancedInstallments, purchase.paidInstallments, purchase.remainingInstallments],
            [2, 0, 4],
        );
    });
});

void test("R10, R12: adelantar con count igual a los restantes liquida la compra y libera la reserva", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        const reply = await world.advance(world.ana, id, { count: 6 });
        assert.equal(reply.status, 200);
        const purchase = reply.body.purchase as Body;
        assert.deepEqual([purchase.status, purchase.active, purchase.nextChargeDate], ["SETTLED", false, null]);
        const account = (await world.account(world.ana, card.id)).body;
        assert.deepEqual(
            [account.balanceInCents, account.installmentReservedInCents, account.availableCreditInCents],
            [6_000, 0, 994_000],
        );
        assert.equal((await world.pay(world.ana, id, {})).status, 409);
        assert.equal((await world.advance(world.ana, id, { count: 1 })).status, 409);
    });
});

void test("R10: adelantar no rechaza por limite aunque la tarjeta este llena de reserva", async () => {
    await withInstallmentWorld(async (world) => {
        const card = await world.card(world.ana, 6_000);
        const id = String((await world.purchase(card.id)).id);
        assert.equal((await world.advance(world.ana, id, { count: 3 })).status, 200);
        assert.equal((await world.pay(world.ana, id, {})).status, 200);
        assert.equal((await world.account(world.ana, card.id)).body.availableCreditInCents, 0);
    });
});

void test("R4, R24: compra el dia del corte: NEXT carga el mes siguiente y CLOSING ese mismo dia", async () => {
    const clock = clockAt("2026-12-15T18:00:00Z");
    await withInstallmentWorld(
        async (world, app) => {
            const next = await world.card();
            const closing = await world.card(world.ana, 1_000_000, AccountType.CREDIT);
            const patched = await app.call("PUT", `/api/v1/accounts/${closing.id}`, world.ana, {
                name: "Cierre",
                cutOffDayPurchaseCycle: "CLOSING",
            });
            assert.equal(patched.status, 200);
            assert.equal(patched.body.cutOffDayPurchaseCycle, "CLOSING");
            assert.equal((await world.purchase(next.id)).nextChargeDate, "2027-01-15");
            assert.equal((await world.purchase(closing.id)).nextChargeDate, "2026-12-15");
        },
        { now: clock.now },
    );
});

void test("R5, R11: una compra previa sin calendario se inicializa al pagar y cuenta como ciclo sin cargar", async () => {
    const clock = clockAt();
    await withInstallmentWorld(
        async (world, app) => {
            const card = await world.card();
            const legacy = InstallmentPurchase.create({
                id: randomUUID(),
                accountId: card.id,
                description: "Previa",
                totalAmountInCents: 6_000,
                totalInstallments: 6,
                monthlyPaymentInCents: 1_000,
            });
            const account = await app.repos.accountRepository.findById(card.id);
            account?.reserveCredit(legacy.remainingDebt);
            if (account) await app.repos.accountRepository.save(account);
            await app.repos.installmentPurchaseRepository.save(legacy);
            const before = await world.get(world.ana, legacy.id);
            assert.equal(before.body.nextChargeDate, null);
            const paid = await world.pay(world.ana, legacy.id, {});
            assert.equal(paid.status, 200);
            assert.equal((paid.body.purchase as Body).nextChargeDate, "2027-01-15");
            assert.equal((await world.pay(world.ana, legacy.id, {})).status, 409);
        },
        { now: clock.now },
    );
});

void test("R19: un usuario ajeno no puede crear, pagar ni cambiar el ciclo sobre una tarjeta con reserva, y la reserva no cambia", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const purchase = await world.seedPurchase(card.id, 6);
        const reserve = async () => (await app.repos.accountRepository.findById(card.id))?.installmentReserved;
        const before = await reserve();
        assert.equal(before?.amountInCents, 6_000);

        assert.equal((await world.create(world.beto, card.id)).status, 422);
        assert.equal((await world.pay(world.beto, purchase.id, {})).status, 404);
        assert.equal((await world.advance(world.beto, purchase.id, { count: 1 })).status, 404);
        assert.equal((await world.cancel(world.beto, purchase.id, {})).status, 404);
        const put = await app.call("PUT", `/api/v1/accounts/${card.id}`, world.beto, {
            name: "Robada",
            cutOffDayPurchaseCycle: "CLOSING",
        });
        assert.equal(put.status, 404);
        const stored = await app.repos.accountRepository.findById(card.id);
        assert.deepEqual([stored?.name, stored?.cutOffDayPurchaseCycle], ["Tarjeta", "NEXT"]);
        assert.deepEqual(await reserve(), before);
        assert.equal((await app.repos.installmentPurchaseRepository.findById(purchase.id))?.isActive, true);
    });
});
