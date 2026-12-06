import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { BusinessConflictError, ForbiddenError } from "../src/domain/errors.js";
import { errorCode } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";
import type { LoanHttpWorld } from "./support/loan-http.js";
import { withLoanWorld } from "./support/loan-http.js";
import { ADMIN_ID, BORROWER_ID, GROUP_ID, LENDER_ID, OUTSIDER_ID, ctx, loanWorld } from "./support/loan-world.js";

const removeMember = (world: LoanHttpWorld, who: Actor, userId: string) =>
    world.app.call("DELETE", `/api/v1/grupohogares/${world.group.id}/miembros/${userId}`, who);
const deleteGroup = (world: LoanHttpWorld, who: Actor) =>
    world.app.call("DELETE", `/api/v1/grupohogares/${world.group.id}`, who);

void test("R15: quitar al prestamista o al prestatario con un prestamo activo es 409 y el miembro sigue", async () => {
    await withLoanWorld(async (world) => {
        await world.loan();
        for (const member of [world.beto, world.carla]) {
            const reply = await removeMember(world, world.ana, member.user.id);
            assert.equal(reply.status, 409);
            assert.equal(errorCode(reply), "conflict");
        }
        const left = await removeMember(world, world.carla, world.carla.user.id);
        assert.equal(left.status, 409);
        const members = await world.app.call("GET", `/api/v1/grupohogares/${world.group.id}/miembros`, world.ana);
        assert.equal((members.body.data as unknown[]).length, 4);
    });
});

void test("R15: un abono parcial sigue bloqueando; liquidar o abonar hasta cero liberan al miembro", async () => {
    await withLoanWorld(async (world) => {
        const viaPayment = String((await world.loan({ amountInCents: 1000 })).id);
        await world.pay(world.carla, viaPayment, 400);
        assert.equal((await removeMember(world, world.ana, world.beto.user.id)).status, 409);
        await world.pay(world.carla, viaPayment, 600);
        assert.equal((await removeMember(world, world.ana, world.beto.user.id)).status, 204);
    });
    await withLoanWorld(async (world) => {
        const id = String((await world.loan()).id);
        assert.equal((await removeMember(world, world.ana, world.carla.user.id)).status, 409);
        await world.liquidate(world.beto, id);
        assert.equal((await removeMember(world, world.ana, world.carla.user.id)).status, 204);
    });
});

void test("R15: borrar el hogar con un prestamo pendiente es 409 y con todos liquidados procede", async () => {
    await withLoanWorld(async (world) => {
        const first = String((await world.loan()).id);
        const second = String((await world.loan({ amountInCents: 500 })).id);
        assert.equal((await deleteGroup(world, world.ana)).status, 409);
        await world.liquidate(world.beto, first);
        assert.equal((await deleteGroup(world, world.ana)).status, 409);
        await world.pay(world.carla, second, 500);
        assert.equal((await deleteGroup(world, world.ana)).status, 204);
    });
});

void test("R15: un ajeno recibe 403 al quitar un miembro o borrar el hogar, nunca el 409 de los prestamos", async () => {
    await withLoanWorld(async (world) => {
        await world.loan();
        assert.equal((await removeMember(world, world.ajeno, world.beto.user.id)).status, 403);
        assert.equal((await deleteGroup(world, world.ajeno)).status, 403);
        assert.equal((await deleteGroup(world, world.admin)).status, 409);
    });
});

void test("R15: sin prestamos la baja funciona como antes", async () => {
    await withLoanWorld(async (world) => {
        assert.equal((await removeMember(world, world.ana, world.carla.user.id)).status, 204);
        assert.equal((await removeMember(world, world.ana, world.lector.user.id)).status, 204);
    });
});

void test("R15: el mensaje del 409 es estatico y no contiene ids, montos ni nombres", async () => {
    const world = await loanWorld();
    const loan = await world.create(ctx(LENDER_ID), { amountInCents: 123456 });
    const failures: Error[] = [];
    await world.removeMember
        .execute({ context: ctx(ADMIN_ID), groupId: GROUP_ID, userId: BORROWER_ID })
        .catch((error: unknown) => {
            failures.push(error as Error);
        });
    await world.deleteGroup.execute({ context: ctx(ADMIN_ID), groupId: GROUP_ID }).catch((error: unknown) => {
        failures.push(error as Error);
    });
    assert.deepEqual(
        failures.map((failure) => [failure instanceof BusinessConflictError, failure.message]),
        [
            [true, "the member still has pending loans"],
            [true, "the group still has pending loans"],
        ],
    );
    for (const failure of failures) {
        for (const secret of [loan.id, LENDER_ID, BORROWER_ID, "123456"]) assert.ok(!failure.message.includes(secret));
    }
});

void test("R15: el 409 se evalua tras autorizar: un ajeno recibe ForbiddenError en los casos de uso", async () => {
    const world = await loanWorld();
    await world.create(ctx(LENDER_ID));
    await assert.rejects(
        world.removeMember.execute({ context: ctx(OUTSIDER_ID), groupId: GROUP_ID, userId: BORROWER_ID }),
        ForbiddenError,
    );
    await assert.rejects(world.deleteGroup.execute({ context: ctx(OUTSIDER_ID), groupId: GROUP_ID }), ForbiddenError);
    await assert.rejects(
        world.deleteGroup.execute({ context: ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), groupId: GROUP_ID }),
        BusinessConflictError,
    );
});
