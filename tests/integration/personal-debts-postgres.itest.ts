import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { UserRole } from "../../src/domain/enums.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { makeUser, serve, testJwtConfig } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { PersonalDebtPaymentExceedsBalanceError } from "../../src/domain/errors.js";
import { definePersonalDebtRepositoryContract, seedWorld } from "../contracts/personal-debt-repository-contract.js";
import { createPostgresBackend, openTestDataSource, resetTables } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

definePersonalDebtRepositoryContract("postgres", () => createPostgresBackend(dataSource));

const constraintOf = async (operation: () => Promise<unknown>): Promise<string> => {
    try {
        await operation();
    } catch (error) {
        const cause = (error as { driverError?: { constraint?: string } }).driverError;
        return cause?.constraint ?? String(error);
    }
    return assert.fail("la restriccion debia rechazar la fila");
};

void test("R23: los CHECK de la deuda y del movimiento rechazan filas incoherentes", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const world = await seedWorld(repos);
    const movement = await world.expense();
    const debt = world.debtOn(movement.id);
    await repos.personalDebtRepository.save(debt);
    const update = (set: string) => () =>
        dataSource.query(`UPDATE deudas_personales SET ${set} WHERE id = $1`, [debt.id]);
    const names = new Set<string>();
    for (const set of [
        "monto_centavos = 0",
        "cobrado_centavos = monto_centavos + 1",
        "estado = 'SETTLED'",
        "estado = 'CANCELLED'",
        "origen = 'INSTALLMENT_PURCHASE'",
    ]) {
        names.add(await constraintOf(update(set)));
    }
    assert.ok(
        [...names].every((name) => name.startsWith("ck_")),
        [...names].join(","),
    );
    assert.ok(PersonalDebtPaymentExceedsBalanceError);
});

void test("R8/R12/R16: sobre PostgreSQL, vista, cobro agrupado, repeticion y rechazo sin efectos", async () => {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }));
    const running = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            ...dormantProjection(repos),
            requestLogging: false,
            auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
        }),
    );
    try {
        const user = makeUser({ role: UserRole.MEMBER, email: "lote@example.test" });
        await repos.userRepository.save(user);
        const token = (await tokenService.sign(user.id)).accessToken;
        const call = async (method: string, path: string, body?: unknown, key?: string) => {
            const response = await fetch(`${running.baseURL}/api/v1${path}`, {
                method,
                headers: {
                    authorization: `Bearer ${token}`,
                    ...(body === undefined ? {} : { "content-type": "application/json" }),
                    ...(key === undefined ? {} : { "idempotency-key": key }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            return { status: response.status, body: (await response.json()) as Record<string, unknown> };
        };
        const created = async (path: string, body: unknown): Promise<string> => {
            const reply = await call("POST", path, body);
            assert.equal(reply.status, 201, JSON.stringify(reply.body));
            return String(reply.body.id);
        };
        const account = await created("/cuentas", { name: "Banco", type: "DEBIT" });
        await created(`/cuentas/${account}/movimientos`, { type: "INCOME", amountInCents: 1_000, description: "s" });
        const contact = await created("/contactos", { name: "Eva" });
        for (const amountInCents of [200, 300]) {
            await created("/deudas-personales", {
                contactId: contact,
                concept: "p",
                amountInCents,
                source: { type: "CASH_LOAN", accountId: account },
            });
        }
        const view = await call("GET", `/contactos/${contact}/por-cobrar`);
        assert.equal(view.status, 200);
        assert.equal(view.body.remainingInCents, 500);

        const path = `/contactos/${contact}/cobros`;
        const body = { accountId: account, amountInCents: 450, snapshot: view.body.snapshot };
        const first = await call("POST", path, body, "pg-lote-0001");
        assert.equal(first.status, 201, JSON.stringify(first.body));
        const repeated = await call("POST", path, body, "pg-lote-0001");
        assert.equal(repeated.status, 200);
        assert.deepEqual(repeated.body, first.body);

        const state = async () => ({
            balance: (await call("GET", `/cuentas/${account}`)).body.balanceInCents,
            view: (await call("GET", `/contactos/${contact}/por-cobrar`)).body,
        });
        const before = await state();
        assert.equal(before.balance, 950);
        const stale = await call("POST", path, body);
        assert.equal(stale.status, 409);
        assert.match(JSON.stringify(stale.body), /debts_changed/);
        assert.equal((await call("POST", path, { ...body, amountInCents: 449 }, "pg-lote-0001")).status, 409);
        assert.deepEqual(await state(), before);
    } finally {
        await running.close();
    }
});
