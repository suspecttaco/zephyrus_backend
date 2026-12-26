import { test } from "node:test";
import assert from "node:assert/strict";
import { seedDebit, seedRecurring } from "./support/statement-cycle-world.js";
import type { Body } from "./support/entities-support.js";
import { MAZATLAN, MEXICO_CITY, withTimeZoneWorld } from "./support/time-zone-world.js";

const RECURRING = "/api/v1/pagos-recurrentes";
const START = { year: 2026, month: 1, day: 1 };

void test("N81 R9: nextDueDate y el listado cambian de dia en la medianoche de la zona del dueno (23:59 y 00:00)", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const mine = await seedDebitWithPayment(world, world.ana.user.id, 15);
        const theirs = await seedDebitWithPayment(world, world.beto.user.id, 15);
        const nextDue = async (who: typeof world.ana, id: string, iso: string) => {
            world.clock.set(iso);
            const reply = await world.app.call("GET", `${RECURRING}/${id}`, who);
            assert.equal(reply.status, 200);
            return reply.body.nextDueDate;
        };
        assert.equal(await nextDue(world.ana, mine, "2026-12-16T06:59:00Z"), "2026-12-15");
        assert.equal(await nextDue(world.ana, mine, "2026-12-16T07:00:00Z"), "2027-01-15");
        assert.equal(await nextDue(world.beto, theirs, "2026-12-16T05:59:00Z"), "2026-12-15");
        assert.equal(await nextDue(world.beto, theirs, "2026-12-16T06:00:00Z"), "2027-01-15");
        world.clock.set("2026-12-16T06:30:00Z");
        const list = await world.app.call("GET", RECURRING, world.ana);
        assert.equal((list.body.data as Body[])[0].nextDueDate, "2026-12-15");
        const listBeto = await world.app.call("GET", RECURRING, world.beto);
        assert.equal((listBeto.body.data as Body[])[0].nextDueDate, "2027-01-15");
    });
});

void test("N81 R9: una ocurrencia sin confirmar pasa de UPCOMING a OVERDUE en la medianoche local del dueno", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        await seedDebitWithPayment(world, world.ana.user.id, 15);
        const statusAt = async (iso: string) => {
            world.clock.set(iso);
            const reply = await world.app.call(
                "GET",
                `${RECURRING}/ocurrencias?from=2026-12-15&to=2026-12-16`,
                world.ana,
            );
            assert.equal(reply.status, 200);
            return (reply.body.data as Body[])[0].status;
        };
        assert.equal(await statusAt("2026-12-16T06:59:00Z"), "UPCOMING");
        assert.equal(await statusAt("2026-12-16T07:00:00Z"), "OVERDUE");
    });
});

void test("N81 R9: confirmar valida la ocurrencia contra el dia de la zona y el posting trae el dia local", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const payment = await seedDebitWithPayment(world, world.ana.user.id, 15, 2);
        await fund(world, world.ana.user.id);
        world.clock.set("2026-12-15T06:30:00Z");
        const reply = await world.app.call("POST", `${RECURRING}/${payment}/confirmaciones`, world.ana, {
            occurrenceDate: "2026-12-15",
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        assert.deepEqual(
            [(reply.body.posting as Body).paidDate, (reply.body.posting as Body).postedDate],
            ["2026-12-14", "2026-12-16"],
        );
        assert.equal((reply.body.movement as Body).postedDate, "2026-12-16");
    });
});

void test("N81 R9: en UTC-6 el mismo instante es ya el dia 15 y el posting y postedDate se mueven un dia", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.beto, MEXICO_CITY);
        const payment = await seedDebitWithPayment(world, world.beto.user.id, 15, 2);
        await fund(world, world.beto.user.id);
        world.clock.set("2026-12-15T06:30:00Z");
        const reply = await world.app.call("POST", `${RECURRING}/${payment}/confirmaciones`, world.beto, {
            occurrenceDate: "2026-12-15",
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        assert.deepEqual(
            [(reply.body.posting as Body).paidDate, (reply.body.posting as Body).postedDate],
            ["2026-12-15", "2026-12-17"],
        );
    });
});

void test("N81 R9: crear un pago recurrente sin startDate arranca el dia civil de la zona del dueno", async () => {
    await withTimeZoneWorld(async (world) => {
        await world.setZone(world.ana, MAZATLAN);
        const debit = await seedDebit(world.repos, world.ana.user.id);
        const debitBeto = await seedDebit(world.repos, world.beto.user.id);
        world.clock.set("2026-12-15T06:30:00Z");
        const body = (accountId: string): Body => ({
            name: "Internet",
            amountInCents: 59_900,
            frequency: "MONTHLY",
            payDay: 14,
            accountId,
        });
        const mine = await world.app.call("POST", RECURRING, world.ana, body(debit.id));
        const theirs = await world.app.call("POST", RECURRING, world.beto, body(debitBeto.id));
        assert.equal(mine.status, 201);
        assert.equal(mine.body.startDate, "2026-12-14");
        assert.equal(mine.body.nextDueDate, "2026-12-14");
        assert.equal(theirs.body.startDate, "2026-12-15");
        assert.equal(theirs.body.nextDueDate, "2027-01-14");
    });
});

async function seedDebitWithPayment(
    world: Parameters<Parameters<typeof withTimeZoneWorld>[0]>[0],
    userId: string,
    payDay: number,
    processingDays = 0,
): Promise<string> {
    const debit = await seedDebit(world.repos, userId);
    const payment = await seedRecurring(world.repos, {
        userId,
        accountId: debit.id,
        payDay,
        startDate: START,
        processingDays,
    });
    return payment.id;
}

async function fund(world: Parameters<Parameters<typeof withTimeZoneWorld>[0]>[0], userId: string): Promise<void> {
    const [account] = await world.repos.accountRepository.findByUser(userId);
    const reply = await world.app.call(
        "POST",
        `/api/v1/cuentas/${account.id}/movimientos`,
        userId === world.ana.user.id ? world.ana : world.beto,
        { type: "INCOME", amountInCents: 1_000_000, description: "Saldo", date: "2026-12-01T18:00:00.000Z" },
    );
    if (reply.status !== 201) throw new Error(`fund failed ${String(reply.status)}`);
}
