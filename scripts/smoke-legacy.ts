import { randomUUID } from "node:crypto";
import { ChangeInstallmentPostingDate } from "../src/application/use-cases/installment-purchases/change-installment-posting-date.js";
import { CreateInstallmentPurchaseForOwner } from "../src/application/use-cases/installment-purchases/create-installment-purchase-for-owner.js";
import { RegisterUser } from "../src/application/use-cases/register-user.js";
import { createBcryptPasswordHasher } from "../src/infrastructure/security/bcrypt-password-hasher.js";
import { CreateAccount } from "../src/application/use-cases/create-account.js";
import { RegisterMovement } from "../src/application/use-cases/register-movement.js";
import { CreateGroup } from "../src/application/use-cases/create-group.js";
import { AddMemberToGroup } from "../src/application/use-cases/add-member-to-group.js";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import { CreateExpense } from "../src/application/use-cases/create-expense.js";
import { CalculateGroupBalance } from "../src/application/use-cases/calculate-group-balance.js";
import { CreateInvestment } from "../src/application/use-cases/create-investment.js";
import { UpdateGroup } from "../src/application/use-cases/update-group.js";
import { RemoveMemberFromGroup } from "../src/application/use-cases/remove-member-from-group.js";
import { RegisterLoan } from "../src/application/use-cases/register-loan.js";
import { LiquidateLoan } from "../src/application/use-cases/liquidate-loan.js";
import { Movement } from "../src/domain/entities/movement.js";
import { Account } from "../src/domain/entities/account.js";
import type { Group } from "../src/domain/entities/group.js";
import type { GroupMembership } from "../src/domain/entities/group-membership.js";
import type { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import type { Investment } from "../src/domain/entities/investment.js";
import type { Loan } from "../src/domain/entities/loan.js";
import type { User } from "../src/domain/entities/user.js";
import type { IAccountRepository } from "../src/domain/repositories/account-repository.js";
import type { IGroupMembershipRepository } from "../src/domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../src/domain/repositories/group-repository.js";
import type { IInstallmentPurchaseRepository } from "../src/domain/repositories/installment-purchase-repository.js";
import type { IInvestmentRepository } from "../src/domain/repositories/investment-repository.js";
import type { ILoanRepository } from "../src/domain/repositories/loan-repository.js";
import type { IMovementRepository } from "../src/domain/repositories/movement-repository.js";
import type { IUserRepository } from "../src/domain/repositories/user-repository.js";
import { AccountType, MovementCategory, MovementType, UserRole } from "../src/domain/enums.js";
import { GetMonthlyReport } from "../src/application/use-cases/reports/get-monthly-report.js";
import { InMemoryReportDataRepository } from "../src/infrastructure/memory/in-memory-report-data-repository.js";
import { BASE_EXPENSE_CATEGORIES } from "../src/domain/expense-category-catalog.js";
import { Money } from "../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import {
    InvalidInstallmentPurchaseError,
    ExpenseSplitMismatchError,
    InvalidExpenseError,
    InvalidLoanError,
    UnauthorizedGroupActionError,
    DomainValidationError,
    NegativeBalanceError,
    InvalidTransferError,
    NotFoundError,
    CreditLimitExceededError,
} from "../src/domain/errors.js";
import { CreateInstallmentPurchase } from "../src/application/use-cases/create-installment-purchase.js";
import { ChargeInstallment } from "../src/application/use-cases/installment-purchases/charge-installment.js";
import { PayInstallment } from "../src/application/use-cases/pay-installment.js";
import { AdvanceInstallments } from "../src/application/use-cases/advance-installments.js";

async function expectThrows(
    label: string,
    fn: () => Promise<unknown>,
    errorClass: abstract new (...args: never[]) => Error,
) {
    try {
        await fn();
    } catch (err) {
        if (err instanceof errorClass) {
            console.log(`ok   - ${label}`);
            return;
        }
        throw new Error(`FAIL - ${label}: threw ${(err as Error).name}, expected ${errorClass.name}`, { cause: err });
    }
    throw new Error(`FAIL - ${label}: did not throw`);
}

function present<T>(value: T | null, label: string): T {
    if (value === null) throw new Error(`FAIL - ${label}: not found`);
    return value;
}

function assertEqual(label: string, actual: unknown, expected: unknown) {
    if (actual !== expected) {
        throw new Error(`FAIL - ${label}: got ${String(actual)}, expected ${String(expected)}`);
    }
    console.log(`ok   - ${label}`);
}

// Los dobles guardan la misma instancia que reciben (sin clonar): el smoke lee las entidades que los casos de uso mutan.
function inMemoryRepo<T extends { id: string }>() {
    const store = new Map<string, T>();
    return {
        store,
        save(entity: T) {
            store.set(entity.id, entity);
            return Promise.resolve();
        },
        findById(id: string) {
            return Promise.resolve(store.get(id) ?? null);
        },
    };
}

// Cada doble implementa solo los métodos que ejecuta el smoke; este es el único punto donde se completa el puerto.
function asPort<P>(partial: Partial<P>): P {
    return partial as P;
}

async function main() {
    const users = {
        ...inMemoryRepo<User>(),
        findByEmail(email: string) {
            return Promise.resolve([...users.store.values()].find((u) => u.email.toString() === email) ?? null);
        },
    };
    const accounts = {
        ...inMemoryRepo<Account>(),
        findByUser(userId: string) {
            return Promise.resolve([...accounts.store.values()].filter((a) => a.userId === userId));
        },
        findForUpdate(ids: readonly string[]) {
            return Promise.resolve(ids.flatMap((id) => accounts.store.get(id) ?? []));
        },
    };
    const movements = {
        ...inMemoryRepo<Movement>(),
        findByAccount(accountId: string) {
            return Promise.resolve(
                [...movements.store.values()].filter(
                    (m) => m.accountId === accountId || m.destinationAccountId === accountId,
                ),
            );
        },
    };
    const groups = inMemoryRepo<Group>();
    const memberships = {
        find(groupId: string, userId: string) {
            return Promise.resolve(
                [...memberships.store.values()].find((m) => m.groupId === groupId && m.userId === userId) ?? null,
            );
        },
        findByGroup() {
            return Promise.resolve([]);
        },
        save(m: GroupMembership) {
            memberships.store.set(`${m.groupId}:${m.userId}`, m);
            return Promise.resolve();
        },
        remove(groupId: string, userId: string) {
            memberships.store.delete(`${groupId}:${userId}`);
            return Promise.resolve();
        },
        store: new Map<string, GroupMembership>(),
    };
    const usersPort = asPort<IUserRepository>(users);
    const accountsPort = asPort<IAccountRepository>(accounts);
    const movementsPort = asPort<IMovementRepository>(movements);
    const groupsPort = asPort<IGroupRepository>(groups);
    const membershipsPort = asPort<IGroupMembershipRepository>(memberships);
    const groupExpenses = createMemoryRepositories({ seedCatalog: true });
    const createExpense = new CreateExpense(
        groupExpenses.expenseRepository,
        groupExpenses.expenseParticipationRepository,
        new CrossBalanceLedger(groupExpenses.crossBalanceRepository),
        groupExpenses.unitOfWork,
    );
    const loans = {
        ...inMemoryRepo<Loan>(),
        findByGroup() {
            return Promise.resolve([]);
        },
    };
    const installmentPurchases = {
        ...inMemoryRepo<InstallmentPurchase>(),
        findByIdForUpdate(id: string) {
            return Promise.resolve(installmentPurchases.store.get(id) ?? null);
        },
        findByAccount(accountId: string) {
            return Promise.resolve([...installmentPurchases.store.values()].filter((p) => p.accountId === accountId));
        },
    };
    const loansPort = asPort<ILoanRepository>(loans);
    const purchasesPort = asPort<IInstallmentPurchaseRepository>(installmentPurchases);
    const investmentsPort = asPort<IInvestmentRepository>(inMemoryRepo<Investment>());

    const hasher = createBcryptPasswordHasher({ cost: 4 });
    const ana = await new RegisterUser(usersPort, hasher).execute({
        email: "ana@test.com",
        password: "x",
        name: "Ana",
    });
    const beto = await new RegisterUser(usersPort, hasher).execute({
        email: "beto@test.com",
        password: "x",
        name: "Beto",
    });

    const account = await new CreateAccount(accountsPort).execute({
        userId: ana.id,
        name: "Nu",
        type: AccountType.CREDIT,
        creditLimitInCents: 5_000_00,
    });

    await new RegisterMovement(movementsPort, accountsPort).execute({
        accountId: account.id,
        type: MovementType.EXPENSE,
        amountInCents: 1_200_00,
        description: "Cena",
    });

    const group = await new CreateGroup(groupsPort, membershipsPort).execute({ name: "Depa", createdBy: ana.id });
    await new AddMemberToGroup(membershipsPort).execute({ groupId: group.id, userId: beto.id });

    await createExpense.execute({
        groupId: group.id,
        paidBy: ana.id,
        categoryId: BASE_EXPENSE_CATEGORIES[1].id,
        amountInCents: 1_000_00,
        description: "Renta",
        split: [
            { userId: ana.id, amountInCents: 500_00 },
            { userId: beto.id, amountInCents: 500_00 },
        ],
    });

    const balance = await new CalculateGroupBalance(
        groupExpenses.expenseRepository,
        groupExpenses.expenseParticipationRepository,
        loansPort,
    ).execute(group.id);
    console.log("Balance:", balance);

    const expense = (amountInCents: number, split: { userId: string; amountInCents: number }[]) =>
        createExpense.execute({
            groupId: group.id,
            paidBy: ana.id,
            categoryId: BASE_EXPENSE_CATEGORIES[0].id,
            amountInCents,
            description: "x",
            split,
        });

    await expectThrows(
        "inv4: split que no suma el total",
        () =>
            expense(100_00, [
                { userId: ana.id, amountInCents: 40_00 },
                { userId: beto.id, amountInCents: 40_00 },
            ]),
        ExpenseSplitMismatchError,
    );
    await expectThrows(
        "inv4: division negativa que sí suma el total",
        () =>
            expense(100_00, [
                { userId: ana.id, amountInCents: 150_00 },
                { userId: beto.id, amountInCents: -50_00 },
            ]),
        InvalidExpenseError,
    );
    await expectThrows(
        "inv4: gasto con monto 0",
        () => expense(0, [{ userId: ana.id, amountInCents: 0 }]),
        InvalidExpenseError,
    );

    const invalidCategory: unknown = "NOPE";
    await expectThrows(
        "inv3: categoria invalida",
        () =>
            Promise.resolve(
                Movement.create({
                    id: "m1",
                    accountId: account.id,
                    type: MovementType.EXPENSE,
                    amountInCents: 100,
                    category: invalidCategory as MovementCategory,
                    description: "x",
                }),
            ),
        DomainValidationError,
    );

    const cash = await new CreateAccount(accountsPort).execute({
        userId: ana.id,
        name: "Efectivo",
        type: AccountType.CASH,
    });
    await expectThrows(
        "inv1: efectivo no puede quedar en negativo",
        () =>
            new RegisterMovement(movementsPort, accountsPort).execute({
                accountId: cash.id,
                type: MovementType.EXPENSE,
                amountInCents: 10_00,
                description: "x",
            }),
        NegativeBalanceError,
    );

    const loan = await new RegisterLoan(loansPort).execute({
        groupId: group.id,
        lenderId: ana.id,
        borrowerId: beto.id,
        loanedAmountInCents: 200_00,
        description: "Prestamo",
    });
    await expectThrows(
        "inv7: prestamo a si mismo",
        () =>
            new RegisterLoan(loansPort).execute({
                groupId: group.id,
                lenderId: ana.id,
                borrowerId: ana.id,
                loanedAmountInCents: 10_00,
                description: "x",
            }),
        InvalidLoanError,
    );
    await new LiquidateLoan(loansPort).execute({ loanId: loan.id });
    await expectThrows(
        "inv7: liquidar dos veces",
        () => new LiquidateLoan(loansPort).execute({ loanId: loan.id }),
        InvalidLoanError,
    );

    await expectThrows(
        "inv9: miembro (no admin) no crea inversion",
        () =>
            new CreateInvestment(investmentsPort, membershipsPort).execute({
                groupId: group.id,
                actorId: beto.id,
                name: "CETES",
            }),
        UnauthorizedGroupActionError,
    );
    await expectThrows(
        "inv9: miembro no edita el grupo",
        () =>
            new UpdateGroup(groupsPort, membershipsPort).execute({
                groupId: group.id,
                actorId: beto.id,
                name: "Otro",
            }),
        UnauthorizedGroupActionError,
    );
    await expectThrows(
        "inv9: miembro no expulsa",
        () =>
            new RemoveMemberFromGroup(membershipsPort).execute({
                groupId: group.id,
                actorId: beto.id,
                userId: ana.id,
            }),
        UnauthorizedGroupActionError,
    );

    await new CreateInvestment(investmentsPort, membershipsPort).execute({
        groupId: group.id,
        actorId: ana.id,
        name: "CETES",
    });
    await new UpdateGroup(groupsPort, membershipsPort).execute({
        groupId: group.id,
        actorId: ana.id,
        name: "Depa 2",
    });
    await new RemoveMemberFromGroup(membershipsPort).execute({
        groupId: group.id,
        actorId: ana.id,
        userId: beto.id,
    });
    console.log("ok   - inv9: admin crea inversion, edita grupo y expulsa");

    // --- Transferencias entre cuentas propias y reporte mensual ---
    const registerMovement = new RegisterMovement(movementsPort, accountsPort);
    const balanceOf = async (id: string): Promise<number> =>
        present(await accounts.findById(id), `account ${id}`).currentBalance.amountInCents;

    const debit = await new CreateAccount(accountsPort).execute({
        userId: ana.id,
        name: "Debito",
        type: AccountType.DEBIT,
    });
    const betoDebit = await new CreateAccount(accountsPort).execute({
        userId: beto.id,
        name: "Beto debito",
        type: AccountType.DEBIT,
    });

    await registerMovement.execute({
        accountId: debit.id,
        type: MovementType.INCOME,
        amountInCents: 10_000_00,
        description: "Quincena",
    });
    await registerMovement.execute({
        accountId: debit.id,
        type: MovementType.EXPENSE,
        amountInCents: 2_000_00,
        category: MovementCategory.GROCERIES,
        description: "Despensa",
    });

    // Pagar la tarjeta Nu (debe 1,200) desde el debito: sale del debito y baja la deuda
    await registerMovement.execute({
        accountId: debit.id,
        destinationAccountId: account.id,
        type: MovementType.TRANSFER,
        amountInCents: 1_200_00,
        description: "Pago tarjeta Nu",
    });
    assertEqual("transfer: baja el saldo del debito", await balanceOf(debit.id), 6_800_00);
    assertEqual("transfer: baja la deuda de la tarjeta", await balanceOf(account.id), 0);

    await expectThrows(
        "transfer: sin cuenta destino",
        () =>
            registerMovement.execute({
                accountId: debit.id,
                type: MovementType.TRANSFER,
                amountInCents: 10_00,
                description: "x",
            }),
        InvalidTransferError,
    );
    await expectThrows(
        "transfer: origen y destino iguales",
        () =>
            registerMovement.execute({
                accountId: debit.id,
                destinationAccountId: debit.id,
                type: MovementType.TRANSFER,
                amountInCents: 10_00,
                description: "x",
            }),
        InvalidTransferError,
    );
    await expectThrows(
        "transfer: no admite categoria",
        () =>
            registerMovement.execute({
                accountId: debit.id,
                destinationAccountId: account.id,
                type: MovementType.TRANSFER,
                amountInCents: 10_00,
                category: MovementCategory.OTHER,
                description: "x",
            }),
        InvalidTransferError,
    );
    await expectThrows(
        "transfer: un gasto no puede tener cuenta destino",
        () =>
            registerMovement.execute({
                accountId: debit.id,
                destinationAccountId: account.id,
                type: MovementType.EXPENSE,
                amountInCents: 10_00,
                description: "x",
            }),
        InvalidTransferError,
    );
    await expectThrows(
        "transfer: solo entre cuentas del mismo usuario",
        () =>
            registerMovement.execute({
                accountId: debit.id,
                destinationAccountId: betoDebit.id,
                type: MovementType.TRANSFER,
                amountInCents: 10_00,
                description: "x",
            }),
        InvalidTransferError,
    );
    await expectThrows(
        "transfer: cuenta destino inexistente",
        () =>
            registerMovement.execute({
                accountId: debit.id,
                destinationAccountId: "no-existe",
                type: MovementType.TRANSFER,
                amountInCents: 10_00,
                description: "x",
            }),
        NotFoundError,
    );
    await expectThrows(
        "transfer: saldo insuficiente en el origen",
        () =>
            registerMovement.execute({
                accountId: debit.id,
                destinationAccountId: account.id,
                type: MovementType.TRANSFER,
                amountInCents: 100_000_00,
                description: "x",
            }),
        NegativeBalanceError,
    );
    await expectThrows(
        "transfer: avance de efectivo sobre el limite de credito",
        () =>
            registerMovement.execute({
                accountId: account.id,
                destinationAccountId: debit.id,
                type: MovementType.TRANSFER,
                amountInCents: 6_000_00,
                description: "x",
            }),
        CreditLimitExceededError,
    );
    assertEqual("transfer fallida: el debito queda intacto", await balanceOf(debit.id), 6_800_00);
    assertEqual("transfer fallida: la tarjeta queda intacta", await balanceOf(account.id), 0);
    await expectThrows(
        "account: applyMovement no acepta TRANSFER",
        async () => {
            const stored = present(await accounts.findById(debit.id), "debit account");
            stored.applyMovement(MovementType.TRANSFER, Money.fromCents(1));
        },
        InvalidTransferError,
    );

    // Reporte: la transferencia no cuenta ni como ingreso ni como gasto
    const report = await new GetMonthlyReport({
        accounts: accountsPort,
        groups: groupsPort,
        memberships: membershipsPort,
        reportData: new InMemoryReportDataRepository(
            groupExpenses.expenseRepository,
            groupExpenses.expenseParticipationRepository,
            movementsPort,
        ),
        installmentPurchases: groupExpenses.installmentPurchaseRepository,
    }).execute({ context: { ownerUserId: ana.id, role: UserRole.MEMBER } });
    const byCategory = new Map(report.byCategory.map((row) => [row.category, row.totalInCents]));
    const byAccount = new Map(report.byAccount.map((row) => [row.accountId, row.expensesInCents]));
    assertEqual("reporte: ingresos", report.totalIncomeInCents, 10_000_00);
    assertEqual("reporte: gastos (sin la transferencia)", report.totalExpensesInCents, 3_200_00);
    assertEqual("reporte: categoria GROCERIES", byCategory.get(MovementCategory.GROCERIES), 2_000_00);
    assertEqual("reporte: categoria OTHER (la cena sin categoria)", byCategory.get(MovementCategory.OTHER), 1_200_00);
    assertEqual("reporte: gasto en la tarjeta", byAccount.get(account.id), 1_200_00);
    assertEqual("reporte: gasto en el debito", byAccount.get(debit.id), 2_000_00);

    // --- Compras a plazos (MSI): pagar la mensualidad, adelantar y atomicidad ---
    // La tarjeta no tiene corte, así que la primera mensualidad vence un mes después: el reloj avanza para cargarla.
    const later = new Date(Date.now() + 35 * 86_400_000);
    const chargeInstallment = new ChargeInstallment(purchasesPort, movementsPort, accountsPort);
    const payInstallment = new PayInstallment(purchasesPort);
    const advanceInstallments = new AdvanceInstallments(purchasesPort, movementsPort, accountsPort);
    const createPurchase = new CreateInstallmentPurchase(purchasesPort, undefined, undefined, accountsPort);

    // Tablet: 1,200 a 12 mensualidades de 100 en la tarjeta Nu (limite 5,000, deuda actual 0)
    const tablet = await createPurchase.execute({
        accountId: account.id,
        description: "Tablet",
        totalAmountInCents: 1_200_00,
        totalInstallments: 12,
        monthlyPaymentInCents: 100_00,
        context: { ownerUserId: ana.id },
    });
    await chargeInstallment.execute({ purchaseId: tablet.id, installmentNumber: 1, now: later });
    assertEqual("msi: cargar la mensualidad avanza el contador", tablet.remainingInstallments, 11);
    assertEqual("msi: la mensualidad se carga a la tarjeta", await balanceOf(account.id), 100_00);

    // Adelantar 3: se quitan las ultimas 3; el contador del mes no cambia
    await advanceInstallments.execute({ purchaseId: tablet.id, count: 3 });
    assertEqual("msi: adelantar descuenta desde el final del plan", tablet.remainingInstallments, 8);
    assertEqual("msi: adelantadas registradas", tablet.prepaidInstallments, 3);
    assertEqual("msi: la deuda restante baja", tablet.remainingDebt.amountInCents, 800_00);
    assertEqual("msi: adelantar cuesta 3 mensualidades", await balanceOf(account.id), 400_00);

    await expectThrows(
        "msi: no se puede adelantar mas de lo que falta",
        () => advanceInstallments.execute({ purchaseId: tablet.id, count: 9 }),
        InvalidInstallmentPurchaseError,
    );
    await expectThrows(
        "msi: adelantar 0 mensualidades",
        () => advanceInstallments.execute({ purchaseId: tablet.id, count: 0 }),
        InvalidInstallmentPurchaseError,
    );
    await expectThrows(
        "msi: adelantar una cantidad no entera",
        () => advanceInstallments.execute({ purchaseId: tablet.id, count: 1.5 }),
        InvalidInstallmentPurchaseError,
    );
    assertEqual("msi: un intento invalido no toca la tarjeta", await balanceOf(account.id), 400_00);

    // Compra grande: la deuda total no cabe en el credito disponible -> el alta se rechaza y nada cambia
    await expectThrows(
        "msi: alta sobre el limite de credito",
        () =>
            createPurchase.execute({
                accountId: account.id,
                description: "Laptop",
                totalAmountInCents: 10_000_00,
                totalInstallments: 10,
                monthlyPaymentInCents: 1_000_00,
                context: { ownerUserId: ana.id },
            }),
        CreditLimitExceededError,
    );
    assertEqual("msi: fallo por limite deja la tarjeta intacta", await balanceOf(account.id), 400_00);

    // Adelantar todo lo restante liquida la compra
    await advanceInstallments.execute({ purchaseId: tablet.id, count: 8 });
    assertEqual("msi: adelantar todo deja 0 pendientes", tablet.remainingInstallments, 0);
    assertEqual("msi: la compra liquidada se desactiva", tablet.isActive, false);
    await expectThrows(
        "msi: no se paga una compra liquidada",
        () => payInstallment.execute({ purchaseId: tablet.id }),
        InvalidInstallmentPurchaseError,
    );

    // --- Fecha de asiento: corregirla mueve y deshace mensualidades sin cambiar saldo mas reserva ---
    const posting = createMemoryRepositories({ seedCatalog: false });
    const cycleCard = Account.create({
        id: randomUUID(),
        userId: ana.id,
        name: "Oro",
        type: AccountType.CREDIT,
        creditLimitInCents: 5_000_00,
        cutOffDay: 18,
    });
    await posting.accountRepository.save(cycleCard);
    const context = { ownerUserId: ana.id, role: UserRole.MEMBER };
    const clock = (): Date => new Date("2026-12-25T18:00:00Z");
    const register = new CreateInstallmentPurchaseForOwner(
        posting.installmentPurchaseRepository,
        posting.accountRepository,
        posting.movementRepository,
        posting.unitOfWork,
        undefined,
        clock,
    );
    const console6 = await register.execute({
        context,
        accountId: cycleCard.id,
        description: "Consola",
        totalAmountInCents: 600_00,
        totalInstallments: 6,
        monthlyPaymentInCents: 100_00,
        postedDate: { year: 2026, month: 12, day: 10 },
    });
    assertEqual("asiento: el alta atrasada carga las mensualidades vencidas", console6.paidInstallments, 2);
    const reschedule = new ChangeInstallmentPostingDate(
        posting.installmentPurchaseRepository,
        posting.accountRepository,
        posting.movementRepository,
        posting.unitOfWork,
        undefined,
        clock,
    );
    const corrected = await reschedule.execute({
        context,
        purchaseId: console6.id,
        postedDate: { year: 2026, month: 12, day: 20 },
    });
    assertEqual("asiento: la segunda mensualidad se deshace", corrected.changes.removed.length, 1);
    assertEqual(
        "asiento: la tarjeta solo debe una mensualidad",
        (await posting.accountRepository.findById(cycleCard.id))?.currentBalance.amountInCents,
        100_00,
    );
}

main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
});
