import { test } from "node:test";
import assert from "node:assert/strict";
import { planInstallmentEdit, type InstallmentEditRequest } from "../src/application/installment-edit.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { Movement } from "../src/domain/entities/movement.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, MovementType } from "../src/domain/enums.js";
import { DomainValidationError, InvalidInstallmentPurchaseError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";

const CUSTOM = "7b0f1b1e-6a2a-4a53-9f55-6f2f0b7a2b10";

const purchaseOf = (category?: string | null) =>
    InstallmentPurchase.create({
        id: "compra",
        accountId: "tarjeta",
        description: "Laptop",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
        category,
    });

const card = Account.create({
    id: "tarjeta",
    userId: "dueno",
    name: "Tarjeta",
    type: AccountType.CREDIT,
    creditLimitInCents: 100_000,
    cutOffDay: 18,
});

const planOf = (purchase: InstallmentPurchase, movements: readonly Movement[], request: InstallmentEditRequest) =>
    planInstallmentEdit({
        purchase,
        account: card,
        movements,
        debts: [],
        request,
        now: new Date("2026-12-25T18:00:00Z"),
        zone: "America/Mexico_City",
    });

const movementOf = (id: string, type: MovementType, description: string) =>
    Movement.create({
        id,
        accountId: "tarjeta",
        type,
        amountInCents: 1_000,
        description,
        installmentPurchaseId: "compra",
    });

void test("N102 R5: la compra nace sin categoria, la admite valida y la copia la conserva", () => {
    assert.equal(purchaseOf().category, null);
    assert.equal(purchaseOf(CUSTOM).clone().category, CUSTOM);
    assert.throws(() => purchaseOf("COMIDA"), InvalidInstallmentPurchaseError);
    assert.throws(() => {
        purchaseOf().categorize("COMIDA");
    }, InvalidInstallmentPurchaseError);
});

void test("N102 R4, R6: revised cambia solo lo pedido y conserva identidad, fecha, numero y corte", () => {
    const props = {
        id: "m",
        accountId: "tarjeta",
        destinationAccountId: null,
        type: MovementType.EXPENSE,
        amount: Money.fromCents(1_000),
        category: null,
        description: "Cargo de mensualidad 1/6: Laptop",
        date: new Date("2026-12-18T18:00:00Z"),
        createdAt: new Date("2026-12-18T18:00:00Z"),
        installmentPurchaseId: "compra",
        installmentNumber: 1,
        billedAtCutOff: true,
    };
    const original = Movement.restore(props);
    const revised = original.revised({ category: CUSTOM });
    assert.deepEqual(revised, Movement.restore({ ...props, category: CUSTOM }));
    assert.equal(revised.revised({ category: null }).category, null);
    assert.throws(() => original.revised({ category: "COMIDA" }), DomainValidationError);
});

void test("N102 R1, R4, R6: el plan conserva cada prefijo y no da categoria al reembolso", () => {
    const movements = [
        movementOf("1", MovementType.EXPENSE, "Pago de mensualidad: Laptop"),
        movementOf("2", MovementType.EXPENSE, "Adelanto de 2 mensualidades: Laptop"),
        movementOf("3", MovementType.EXPENSE, "Adelanto por monto: Laptop"),
        movementOf("4", MovementType.INCOME, "Reembolso: Laptop"),
    ];
    const purchase = purchaseOf();
    const plan = planOf(purchase, movements, { description: "Mac: 14", category: "RENT" });
    assert.deepEqual(
        plan.saved.map((movement) => [movement.description, movement.category]),
        [
            ["Pago de mensualidad: Mac: 14", "RENT"],
            ["Adelanto de 2 mensualidades: Mac: 14", "RENT"],
            ["Adelanto por monto: Mac: 14", "RENT"],
            ["Reembolso: Mac: 14", null],
        ],
    );
    assert.equal(plan.purchase.description, "Mac: 14");
    assert.equal(purchase.description, "Laptop");
    assert.equal(planOf(purchase, movements, { description: "Laptop", category: null }).changed, false);
    assert.equal(planOf(purchase, movements, { category: "RENT" }).saved.length, 3);
});
