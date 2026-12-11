import { test } from "node:test";
import assert from "node:assert/strict";
import { CreateRecurringPayment } from "../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import { DeleteRecurringPayment } from "../src/application/use-cases/recurring-payments/delete-recurring-payment.js";
import { UpdateRecurringPayment } from "../src/application/use-cases/recurring-payments/update-recurring-payment.js";
import { DeleteAccount } from "../src/application/use-cases/delete-account.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, RecurringFrequency } from "../src/domain/enums.js";
import { BusinessConflictError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-10T18:00:00.000Z");
const ctx = { ownerUserId: OWNER };

async function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const make = async (name: string): Promise<Account> => {
        const account = Account.create({ id: crypto.randomUUID(), userId: OWNER, name, type: AccountType.DEBIT });
        await repos.accountRepository.save(account);
        return account;
    };
    const [cuenta, otra] = [await make("Cuenta"), await make("Otra")];
    const input = (accountId: string) => ({
        name: "Internet",
        amountInCents: 100,
        frequency: RecurringFrequency.MONTHLY,
        payDay: 12,
        accountId,
    });
    const create = new CreateRecurringPayment(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        () => NOW,
    );
    const update = new UpdateRecurringPayment(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        () => NOW,
    );
    const remove = new DeleteRecurringPayment(repos.recurringPaymentRepository, repos.unitOfWork);
    const deleteAccount = new DeleteAccount(
        repos.accountRepository,
        repos.movementRepository,
        repos.installmentPurchaseRepository,
        repos.unitOfWork,
        undefined,
        repos.recurringPaymentRepository,
    );
    return { repos, cuenta, otra, input, create, update, remove, deleteAccount };
}

void test("R14: borrar una cuenta que es la de cargo de un pago responde 409 y la cuenta sigue", async () => {
    const world = await setup();
    await world.create.execute({ context: ctx, payment: world.input(world.cuenta.id) });
    await assert.rejects(
        () => world.deleteAccount.execute({ accountId: world.cuenta.id, context: ctx }),
        (error: unknown) =>
            error instanceof BusinessConflictError && error.message === "account has recurring payments",
    );
    assert.ok(await world.repos.accountRepository.findById(world.cuenta.id));
});

void test("R14: cambiar la cuenta de cargo libera la anterior y borrar el pago libera la actual", async () => {
    const world = await setup();
    const { payment } = await world.create.execute({ context: ctx, payment: world.input(world.cuenta.id) });
    await world.update.execute({ context: ctx, paymentId: payment.id, payment: world.input(world.otra.id) });
    await world.deleteAccount.execute({ accountId: world.cuenta.id, context: ctx });
    assert.equal(await world.repos.accountRepository.findById(world.cuenta.id), null);
    await assert.rejects(
        () => world.deleteAccount.execute({ accountId: world.otra.id, context: ctx }),
        BusinessConflictError,
    );
    await world.remove.execute({ context: ctx, paymentId: payment.id });
    await world.deleteAccount.execute({ accountId: world.otra.id, context: ctx });
    assert.equal(await world.repos.accountRepository.findById(world.otra.id), null);
});

void test("R14: una cuenta sin pagos se borra como antes", async () => {
    const world = await setup();
    await world.deleteAccount.execute({ accountId: world.otra.id, context: ctx });
    assert.equal(await world.repos.accountRepository.findById(world.otra.id), null);
});
