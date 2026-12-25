import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { demoContext } from "../support/demo-context.js";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createApp, type AppDependencies } from "../../src/presentation/app.js";
import { defaultAuthDependencies } from "../support/app-auth-defaults.js";
import { failOnAccountSave } from "./failing-repositories.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

type Json = Record<string, unknown>;

interface ContractRun {
    repos: ContractRepositories;
    baseURL: string;
    withOverrides: (overrides: Partial<AppDependencies>) => Promise<string>;
    call: (
        method: string,
        path: string,
        body?: unknown,
        baseURL?: string,
    ) => Promise<{ status: number; body: unknown }>;
    post: (path: string, body: unknown) => Promise<Json>;
    get: (path: string) => Promise<Json>;
    list: (path: string) => Promise<Json[]>;
    page: (path: string) => Promise<MovementPageBody>;
}

interface MovementPageBody {
    data: Json[];
    page: number;
    limit: number;
    total: number;
    totalPages: number;
}

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

async function startServer(app: ReturnType<typeof createApp>): Promise<{ server: Server; baseURL: string }> {
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("failed to bind test server");
    return { server, baseURL: `http://127.0.0.1:${String(address.port)}` };
}

async function openRun(backend: ContractBackend): Promise<{ run: ContractRun; close: () => Promise<void> }> {
    const servers: Server[] = [];
    const auth = defaultAuthDependencies(backend.repos.userRepository);
    const token = (await auth.tokenService.sign(DEMO_USER_ID)).accessToken;
    const launch = async (overrides: Partial<AppDependencies>): Promise<string> => {
        const app = createApp({
            computePool: new InlineComputePool(),
            ...backend.repos,
            ...dormantProjection(backend.repos),
            requestLogging: false,
            auth,
            ...overrides,
        });
        const { server, baseURL } = await startServer(app);
        servers.push(server);
        return baseURL;
    };
    const baseURL = await launch({});

    const call: ContractRun["call"] = async (method, path, body, url = baseURL) => {
        const response = await fetch(`${url}${path}`, {
            method,
            headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, body: text.length > 0 ? (JSON.parse(text) as unknown) : null };
    };

    const run: ContractRun = {
        repos: backend.repos,
        baseURL,
        withOverrides: launch,
        call,
        async post(path, body) {
            const response = await call("POST", path, body);
            assert.equal(response.status, 201, JSON.stringify(response.body));
            return response.body as Json;
        },
        async get(path) {
            const response = await call("GET", path);
            assert.equal(response.status, 200, JSON.stringify(response.body));
            return response.body as Json;
        },
        async page(path) {
            const response = await call("GET", path);
            assert.equal(response.status, 200, JSON.stringify(response.body));
            return response.body as MovementPageBody;
        },
        async list(path) {
            const response = await call("GET", path);
            assert.equal(response.status, 200);
            return response.body as Json[];
        },
    };

    return {
        run,
        close: async () => {
            for (const server of servers) {
                await new Promise<void>((resolve) => {
                    server.close(() => {
                        resolve();
                    });
                    server.closeAllConnections();
                });
            }
            await backend.dispose();
        },
    };
}

export function defineHttpParityScenarios(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`http parity: ${label}`, () => {
        async function scenario(body: (api: ContractRun) => Promise<void>): Promise<void> {
            const { run, close } = await openRun(await createBackend());
            try {
                await body(run);
            } finally {
                await close();
            }
        }

        async function balanceOf(api: ContractRun, accountId: string): Promise<unknown> {
            return (await api.get(`/api/v1/accounts/${accountId}`)).balanceInCents;
        }

        async function fund(api: ContractRun, accountId: string, amountInCents: number): Promise<Json> {
            return api.post(`/api/v1/accounts/${accountId}/movements`, {
                type: "INCOME",
                amountInCents,
                description: "fondo",
            });
        }

        void test("CRUD de cuentas, incluida una de crédito", () =>
            scenario(async (api) => {
                const debit = await api.post("/api/v1/accounts", { name: "Débito ñ", type: "DEBIT" });
                assert.equal(debit.name, "Débito ñ");
                assert.equal(debit.type, "DEBIT");
                assert.equal(debit.balanceInCents, 0);
                assert.equal(debit.creditLimitInCents, null);
                assert.equal(debit.availableCreditInCents, null);

                const credit = await api.post("/api/v1/accounts", {
                    name: "Crédito",
                    type: "CREDIT",
                    creditLimitInCents: 100_000,
                    cutOffDay: 15,
                });
                assert.equal(credit.creditLimitInCents, 100_000);
                assert.equal(credit.availableCreditInCents, 100_000);
                assert.equal(credit.cutOffDay, 15);

                assert.deepEqual(await api.get(`/api/v1/accounts/${String(credit.id)}`), credit);
                assert.deepEqual(
                    (await api.list("/api/v1/accounts")).map((account) => account.id),
                    [debit.id, credit.id],
                );

                const renamed = await api.call("PUT", `/api/v1/accounts/${String(debit.id)}`, { name: "Renombrada" });
                assert.equal(renamed.status, 200);
                assert.equal((renamed.body as Json).name, "Renombrada");
                assert.equal((renamed.body as Json).createdAt, debit.createdAt);
                assert.deepEqual(
                    (await api.list("/api/v1/accounts")).map((account) => account.id),
                    [debit.id, credit.id],
                );

                const removed = await api.call("DELETE", `/api/v1/accounts/${String(debit.id)}`);
                assert.equal(removed.status, 204);
                assert.equal((await api.call("GET", `/api/v1/accounts/${String(debit.id)}`)).status, 404);
            }));

        void test("ingreso y gasto actualizan el saldo y se listan de la fecha más reciente a la más antigua", () =>
            scenario(async (api) => {
                const account = await api.post("/api/v1/accounts", { name: "Saldos", type: "DEBIT" });
                const id = String(account.id);
                const income = await api.post(`/api/v1/accounts/${id}/movements`, {
                    type: "INCOME",
                    amountInCents: 10_000,
                    category: "OTHER",
                    description: "nómina 'x' \"y\"",
                    date: "2026-01-15T10:00:00.123Z",
                });
                assert.equal(income.type, "INCOME");
                assert.equal(income.category, "OTHER");
                assert.equal(income.date, "2026-01-15T10:00:00.123Z");
                assert.equal(income.description, "nómina 'x' \"y\"");

                const expense = await api.post(`/api/v1/accounts/${id}/movements`, {
                    type: "EXPENSE",
                    amountInCents: 4_000,
                    category: "GROCERIES",
                    description: "super",
                });
                assert.equal(await balanceOf(api, id), 6_000);
                assert.deepEqual(await api.get(`/api/v1/accounts/${id}/movements/${String(income.id)}`), income);
                assert.deepEqual(
                    (await api.page(`/api/v1/accounts/${id}/movements`)).data.map((movement) => movement.id),
                    [expense.id, income.id],
                );
            }));

        void test("el listado de movimientos pagina, ordena con empates, filtra y rechaza consultas inválidas", () =>
            scenario(async (api) => {
                const id = String((await api.post("/api/v1/accounts", { name: "Paginada", type: "DEBIT" })).id);
                const path = `/api/v1/accounts/${id}/movements`;
                const seeds = [
                    ["INCOME", 900, "2026-03-01T00:00:00.000Z", "OTHER"],
                    ["EXPENSE", 300, "2026-03-02T00:00:00.000Z", "RENT"],
                    ["EXPENSE", 200, "2026-03-02T00:00:00.000Z", "GROCERIES"],
                    ["EXPENSE", 100, "2026-03-04T00:00:00.000Z", "RENT"],
                    ["INCOME", 50, "2026-03-05T00:00:00.000Z", "OTHER"],
                ] as const;
                const ids: string[] = [];
                for (const [type, amountInCents, date, category] of seeds) {
                    const created = await api.post(path, { type, amountInCents, description: "m", date, category });
                    ids.push(String(created.id));
                }
                const idsOf = async (query: string) => (await api.page(`${path}${query}`)).data.map((row) => row.id);

                assert.deepEqual(await idsOf(""), [ids[4], ids[3], ids[2], ids[1], ids[0]]);
                assert.deepEqual(await idsOf("?order=asc"), ids);
                assert.deepEqual(await idsOf("?sortBy=amountInCents&order=asc"), [
                    ids[4],
                    ids[3],
                    ids[2],
                    ids[1],
                    ids[0],
                ]);
                assert.deepEqual(await idsOf("?sortBy=date&order=desc&limit=3&page=2"), [ids[1], ids[0]]);
                assert.deepEqual(await idsOf("?type=EXPENSE&order=asc"), [ids[1], ids[2], ids[3]]);
                assert.deepEqual(await idsOf("?category=RENT&order=asc"), [ids[1], ids[3]]);
                assert.deepEqual(await idsOf("?order=asc&from=2026-03-02T00:00:00.000Z&to=2026-03-05T00:00:00.000Z"), [
                    ids[1],
                    ids[2],
                    ids[3],
                ]);
                const second = await api.page(`${path}?limit=2&page=2`);
                assert.deepEqual([second.page, second.limit, second.total, second.totalPages], [2, 2, 5, 3]);
                assert.deepEqual((await api.page(`${path}?page=9`)).data, []);
                for (const query of ["?limit=0", "?sortBy=fecha", "?type=income", "?page=1&page=2", "?search=x"]) {
                    const reply = await api.call("GET", `${path}${query}`);
                    assert.equal(reply.status, 400, query);
                    assert.equal((reply.body as { error: { code: string } }).error.code, "invalid_request");
                }
            }));

        void test("transferencia mueve saldos de ambas cuentas y se lista una sola vez en cada una", () =>
            scenario(async (api) => {
                const debit = String((await api.post("/api/v1/accounts", { name: "Origen", type: "DEBIT" })).id);
                const credit = String(
                    (
                        await api.post("/api/v1/accounts", {
                            name: "Tarjeta",
                            type: "CREDIT",
                            creditLimitInCents: 100_000,
                        })
                    ).id,
                );
                await fund(api, debit, 50_000);
                await api.post(`/api/v1/accounts/${credit}/movements`, {
                    type: "EXPENSE",
                    amountInCents: 30_000,
                    description: "compra",
                });
                const transfer = await api.post(`/api/v1/accounts/${debit}/movements`, {
                    type: "TRANSFER",
                    amountInCents: 20_000,
                    description: "pago tarjeta",
                    destinationAccountId: credit,
                });
                assert.equal(transfer.destinationAccountId, credit);
                assert.equal(await balanceOf(api, debit), 30_000);
                assert.equal(await balanceOf(api, credit), 10_000);

                const fromDebit = (await api.page(`/api/v1/accounts/${debit}/movements`)).data;
                const fromCredit = (await api.page(`/api/v1/accounts/${credit}/movements`)).data;
                assert.equal(fromDebit.filter((movement) => movement.id === transfer.id).length, 1);
                assert.equal(fromCredit.filter((movement) => movement.id === transfer.id).length, 1);
                assert.equal(fromDebit.length, 2);
                assert.equal(fromCredit.length, 2);
                assert.equal(fromDebit[0]?.id, transfer.id);
                assert.equal(fromCredit[0]?.id, transfer.id);
            }));

        void test("editar y borrar un movimiento ajusta saldos; transferencia no se borra", () =>
            scenario(async (api) => {
                const id = String((await api.post("/api/v1/accounts", { name: "Editable", type: "DEBIT" })).id);
                const other = String((await api.post("/api/v1/accounts", { name: "Otra", type: "DEBIT" })).id);
                await fund(api, id, 10_000);
                const expense = await api.post(`/api/v1/accounts/${id}/movements`, {
                    type: "EXPENSE",
                    amountInCents: 5_000,
                    category: "GROCERIES",
                    description: "original",
                    date: "2026-02-01T00:00:00.000Z",
                });
                assert.equal(await balanceOf(api, id), 5_000);

                const edited = await api.call("PUT", `/api/v1/accounts/${id}/movements/${String(expense.id)}`, {
                    type: "EXPENSE",
                    amountInCents: 3_000,
                    accountId: id,
                    description: "corregido",
                    date: "2026-02-01T00:00:00.000Z",
                    category: "GROCERIES",
                });
                assert.equal(edited.status, 200);
                assert.equal((edited.body as Json).amountInCents, 3_000);
                assert.equal((edited.body as Json).description, "corregido");
                assert.equal((edited.body as Json).createdAt, expense.createdAt);
                assert.equal(await balanceOf(api, id), 7_000);

                const removed = await api.call("DELETE", `/api/v1/accounts/${id}/movements/${String(expense.id)}`);
                assert.equal(removed.status, 204);
                assert.equal(await balanceOf(api, id), 10_000);
                assert.equal(
                    (await api.call("GET", `/api/v1/accounts/${id}/movements/${String(expense.id)}`)).status,
                    404,
                );

                const transfer = await api.post(`/api/v1/accounts/${id}/movements`, {
                    type: "TRANSFER",
                    amountInCents: 1_000,
                    description: "t",
                    destinationAccountId: other,
                });
                const rejected = await api.call("DELETE", `/api/v1/accounts/${id}/movements/${String(transfer.id)}`);
                assert.equal(rejected.status, 409);
                assert.equal(await balanceOf(api, id), 9_000);
                assert.equal(await balanceOf(api, other), 1_000);
            }));

        void test("borrar una cuenta con movimientos, compras o saldo distinto de cero responde 409", () =>
            scenario(async (api) => {
                const withMovement = String(
                    (await api.post("/api/v1/accounts", { name: "Con mov", type: "DEBIT" })).id,
                );
                await fund(api, withMovement, 1_000);
                assert.equal((await api.call("DELETE", `/api/v1/accounts/${withMovement}`)).status, 409);
                assert.equal((await api.page(`/api/v1/accounts/${withMovement}/movements`)).data.length, 1);

                const withPurchase = String(
                    (
                        await api.post("/api/v1/accounts", {
                            name: "Con MSI",
                            type: "CREDIT",
                            creditLimitInCents: 500_000,
                        })
                    ).id,
                );
                await api.repos.installmentPurchaseRepository.save(
                    InstallmentPurchase.create({
                        id: randomUUID(),
                        accountId: withPurchase,
                        description: "compra",
                        totalAmountInCents: 120_000,
                        totalInstallments: 12,
                        monthlyPaymentInCents: 10_000,
                    }),
                );
                assert.equal((await api.call("DELETE", `/api/v1/accounts/${withPurchase}`)).status, 409);
                assert.equal((await api.call("GET", `/api/v1/accounts/${withPurchase}`)).status, 200);

                const indebted = Account.create({
                    id: randomUUID(),
                    userId: demoContext().ownerUserId,
                    name: "Con saldo",
                    type: AccountType.DEBIT,
                });
                indebted.applyMovement(MovementType.INCOME, Money.fromCents(500));
                await api.repos.accountRepository.save(indebted);
                assert.equal((await api.call("DELETE", `/api/v1/accounts/${indebted.id}`)).status, 409);

                const empty = String((await api.post("/api/v1/accounts", { name: "Vacía", type: "CASH" })).id);
                assert.equal((await api.call("DELETE", `/api/v1/accounts/${empty}`)).status, 204);
            }));

        void test("cancelar una compra MSI libera la reserva, abona lo cargado y conserva cargos y registro", () =>
            scenario(async (api) => {
                const account = String(
                    (
                        await api.post("/api/v1/accounts", {
                            name: "MSI",
                            type: "CREDIT",
                            creditLimitInCents: 200_000,
                            cutOffDay: 10,
                        })
                    ).id,
                );
                const created = await api.call("POST", "/api/v1/compras-plazos", {
                    accountId: account,
                    description: "TV",
                    totalAmountInCents: 120_000,
                    totalInstallments: 12,
                    monthlyPaymentInCents: 10_000,
                });
                assert.equal(created.status, 201);
                const purchaseId = String((created.body as Json).id);
                assert.equal((created.body as Json).paidInstallments, 1);
                assert.equal(await balanceOf(api, account), 10_000);

                const advanced = await api.call("POST", `/api/v1/compras-plazos/${purchaseId}/adelantar`, { count: 3 });
                assert.equal(advanced.status, 200);
                assert.equal(await balanceOf(api, account), 40_000);
                assert.equal((await api.page(`/api/v1/accounts/${account}/movements`)).data.length, 2);

                const cancelled = await api.call("POST", `/api/v1/installment-purchases/${purchaseId}/cancel`);
                assert.equal(cancelled.status, 200);
                const body = cancelled.body as Json;
                assert.equal(body.active, false);
                assert.equal(body.advancedInstallments, 3);
                assert.equal(await balanceOf(api, account), 0);
                const movements = (await api.page(`/api/v1/accounts/${account}/movements`)).data;
                assert.equal(movements.length, 3, "los cargos se conservan y el reembolso se agrega");
                assert.deepEqual(
                    movements.map((movement) => `${String(movement.type)} ${String(movement.amountInCents)}`).sort(),
                    ["EXPENSE 10000", "EXPENSE 30000", "INCOME 40000"],
                );
                assert.equal((await api.repos.installmentPurchaseRepository.findById(purchaseId))?.isActive, false);

                assert.equal(
                    (await api.call("POST", `/api/v1/installment-purchases/${purchaseId}/cancel`)).status,
                    409,
                );
            }));

        void test("recursos ajenos o inexistentes y ids que no son UUID responden 404", () =>
            scenario(async (api) => {
                const foreign = Account.create({
                    id: randomUUID(),
                    userId: OTHER_USER_ID,
                    name: "Ajena",
                    type: AccountType.DEBIT,
                });
                await api.repos.accountRepository.save(foreign);
                const mine = String((await api.post("/api/v1/accounts", { name: "Mía", type: "DEBIT" })).id);
                const movement = await fund(api, mine, 100);

                const notFound = [
                    ["GET", `/api/v1/accounts/${foreign.id}`],
                    ["GET", `/api/v1/accounts/${MISSING_ID}`],
                    ["PUT", `/api/v1/accounts/${foreign.id}`],
                    ["DELETE", `/api/v1/accounts/${foreign.id}`],
                    ["GET", `/api/v1/accounts/${foreign.id}/movements`],
                    ["GET", `/api/v1/accounts/${mine}/movements/${MISSING_ID}`],
                    ["GET", `/api/v1/accounts/${foreign.id}/movements/${String(movement.id)}`],
                    ["POST", `/api/v1/installment-purchases/${MISSING_ID}/cancel`],
                    ["GET", "/api/v1/accounts/not-a-uuid"],
                    ["GET", "/api/v1/accounts/not-a-uuid/movements"],
                    ["GET", `/api/v1/accounts/${mine}/movements/not-a-uuid`],
                    ["DELETE", "/api/v1/accounts/not-a-uuid"],
                    ["POST", "/api/v1/installment-purchases/not-a-uuid/cancel"],
                ] as const;
                for (const [method, path] of notFound) {
                    const response = await api.call(method, path, method === "PUT" ? { name: "x" } : undefined);
                    assert.equal(response.status, 404, `${method} ${path}`);
                    assert.equal((response.body as { error: { code: string } }).error.code, "not_found");
                }
                assert.deepEqual(await api.list("/api/v1/accounts"), [await api.get(`/api/v1/accounts/${mine}`)]);
            }));

        void test("si el segundo save de una transferencia falla, saldos y movimientos quedan intactos", () =>
            scenario(async (api) => {
                const source = String((await api.post("/api/v1/accounts", { name: "Origen", type: "DEBIT" })).id);
                const target = String((await api.post("/api/v1/accounts", { name: "Destino", type: "DEBIT" })).id);
                await fund(api, source, 10_000);

                const failingURL = await api.withOverrides({
                    accountRepository: failOnAccountSave(api.repos.accountRepository, target),
                });
                const failed = await api.call(
                    "POST",
                    `/api/v1/accounts/${source}/movements`,
                    { type: "TRANSFER", amountInCents: 4_000, description: "falla", destinationAccountId: target },
                    failingURL,
                );
                assert.equal(failed.status, 500);
                assert.equal((failed.body as { error: { code: string } }).error.code, "internal_server_error");

                assert.equal(await balanceOf(api, source), 10_000);
                assert.equal(await balanceOf(api, target), 0);
                assert.equal((await api.page(`/api/v1/accounts/${source}/movements`)).data.length, 1);
                assert.deepEqual((await api.page(`/api/v1/accounts/${target}/movements`)).data, []);
            }));
    });
}
