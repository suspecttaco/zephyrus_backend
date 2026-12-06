import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccountType, MovementType } from "../src/domain/enums.js";
import { Account } from "../src/domain/entities/account.js";
import { MemoryUnitOfWork } from "../src/infrastructure/memory/memory-unit-of-work.js";
import { Money } from "../src/domain/value-objects/money.js";
import { UserRole } from "../src/domain/enums.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { createMemoryRepositories } from "./helpers.js";
import { startRbacApp } from "./support/rbac-support.js";

void test("createMemoryRepositories entrega el UnitOfWork que serializa las escrituras", () => {
    const repos = createMemoryRepositories();
    assert.ok(repos.unitOfWork instanceof MemoryUnitOfWork);
});

void test("cincuenta transacciones con esperas intercaladas no se mezclan", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const account = Account.create({ id: randomUUID(), userId: randomUUID(), name: "Cuenta", type: AccountType.DEBIT });
    await repos.accountRepository.save(account);
    await Promise.all(
        Array.from({ length: 50 }, () =>
            repos.unitOfWork.run(async () => {
                const current = await repos.accountRepository.findById(account.id);
                await new Promise((resolve) => setImmediate(resolve));
                current?.applyMovement(MovementType.INCOME, Money.fromCents(1));
                if (current) await repos.accountRepository.save(current);
            }),
        ),
    );
    assert.equal((await repos.accountRepository.findById(account.id))?.currentBalance.amountInCents, 50);
});

void test("una excepcion dentro de la transaccion revierte los repositorios y no envenena la cola", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const account = Account.create({ id: randomUUID(), userId: randomUUID(), name: "Cuenta", type: AccountType.DEBIT });
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.accountRepository.save(account);
            throw new Error("rechazo de dominio");
        }),
        /rechazo de dominio/,
    );
    assert.equal(await repos.accountRepository.findById(account.id), null);
    assert.equal(await repos.unitOfWork.run(() => Promise.resolve("sigue")), "sigue");
});

void test("cada escritura de cuentas, movimientos y hogares entra en unitOfWork.run", async () => {
    let runs = 0;
    const rbac = await startRbacApp((repos) => ({
        unitOfWork: {
            run: (operation) => {
                runs += 1;
                return repos.unitOfWork.run(operation);
            },
            afterCommit: (hook) => {
                repos.unitOfWork.afterCommit(hook);
            },
        },
    }));
    try {
        await seedFixtures(rbac.repos);
        const owner = await rbac.addUser(UserRole.MEMBER);
        const token = await rbac.tokenOf(owner);
        const create = async (name: string): Promise<string> => {
            const reply = await rbac.send("POST", "/api/v1/accounts", { body: { name, type: "DEBIT" }, token });
            return ((await reply.json()) as { id: string }).id;
        };
        const accountId = await create("A");
        const otherId = await create("B");
        const income = await rbac.send("POST", `/api/v1/accounts/${accountId}/movements`, {
            body: { type: "INCOME", amountInCents: 100, description: "i" },
            token,
        });
        const movementId = ((await income.json()) as { id: string }).id;
        const writes: [string, string, unknown, string][] = [
            ["PUT", `/api/v1/accounts/${accountId}`, { name: "Nueva" }, token],
            [
                "POST",
                `/api/v1/accounts/${accountId}/movements`,
                { type: "TRANSFER", amountInCents: 10, description: "t", destinationAccountId: otherId },
                token,
            ],
            ["DELETE", `/api/v1/accounts/${accountId}/movements/${movementId}`, undefined, token],
            ["DELETE", `/api/v1/accounts/${otherId}`, undefined, token],
            ["POST", "/api/v1/grupohogares", { name: "Casa" }, token],
        ];
        for (const [method, path, body, bearer] of writes) {
            const before = runs;
            await rbac.send(method, path, { body, token: bearer });
            assert.ok(runs > before, `${method} ${path} no uso unitOfWork.run`);
        }
    } finally {
        await rbac.close();
    }
});
