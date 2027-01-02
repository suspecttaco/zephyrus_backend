import { SupportRequest } from "../../src/domain/entities/support-request.js";
import type { ISupportRequestRepository } from "../../src/domain/repositories/support-request-repository.js";
import { Feedback } from "../../src/domain/entities/feedback.js";
import { FeedbackType, GroupRole } from "../../src/domain/enums.js";
import { randomUUID } from "node:crypto";
import { newReleaseNote, nextReleaseNoteDate, publishedNote } from "./release-note-support.js";
import { Account } from "../../src/domain/entities/account.js";
import { todayIn } from "../../src/application/business-date.js";
import { addDays } from "../../src/domain/civil-date.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { Notification } from "../../src/domain/entities/notification.js";
import type { User } from "../../src/domain/entities/user.js";
import { AccountType, MovementType, NotificationType, UserRole } from "../../src/domain/enums.js";
import type { IGroupMembershipRepository } from "../../src/domain/repositories/group-membership-repository.js";
import type { IHouseholdInvitationRepository } from "../../src/domain/repositories/household-invitation-repository.js";
import { HouseholdInvitation } from "../../src/domain/entities/household-invitation.js";
import { generateInvitationCode, hashInvitationCode } from "../../src/application/invitation-code.js";
import type { IUserRepository } from "../../src/domain/repositories/user-repository.js";
import type { IAccountRepository } from "../../src/domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../src/domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../src/domain/repositories/movement-repository.js";
import type { IReleaseNoteRepository } from "../../src/domain/repositories/release-note-repository.js";
import type { IFeedbackRepository } from "../../src/domain/repositories/feedback-repository.js";
import type { INotificationRepository } from "../../src/domain/repositories/notification-repository.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import type { IOwnCategoryRepository } from "../../src/domain/repositories/own-category-repository.js";
import { BASE_EXPENSE_CATEGORIES } from "../../src/domain/expense-category-catalog.js";

export const ACTORS = ["owner", "member", "reader", "stranger", "admin", "anonymous"] as const;
export type Actor = (typeof ACTORS)[number];

export interface BolaHarness {
    send: (
        method: string,
        path: string,
        options?: { token?: string; body?: unknown; rawBody?: string },
    ) => Promise<Response>;
    addUser: (role: UserRole, email?: string) => Promise<User>;
    tokenOf: (user: User) => Promise<string>;
    resetThrottles?: () => void;
    repos: {
        userRepository: IUserRepository;
        groupMembershipRepository: IGroupMembershipRepository;
        householdInvitationRepository: IHouseholdInvitationRepository;
        notificationRepository: INotificationRepository;
        feedbackRepository: IFeedbackRepository;
        releaseNoteRepository: IReleaseNoteRepository;
        supportRequestRepository: ISupportRequestRepository;
        accountRepository: IAccountRepository;
        movementRepository: IMovementRepository;
        installmentPurchaseRepository: IInstallmentPurchaseRepository;
        ownCategoryRepository: IOwnCategoryRepository;
    };
}

export interface HouseholdIds {
    group: string;
    emptyGroup: string;
    expense: string;
    participation: string;
    settlement: string;
    loan: string;
    investment: string;
    shoppingList: string;
    shoppingItem: string;
    notification: string;
    owner: string;
    member: string;
    spare: string;
    loner: string;
    category: string;
    ownCategory: string;
    personalCategory: string;
    account: string;
    spareAccount: string;
    movement: string;
    card: string;
    purchase: string;
    contact: string;
    debtContact: string;
    receivableSnapshot: string;
    archivedContact: string;
    feedback: string;
    releaseNote: string;
    supportRequest: string;
    debt: string;
    householdDebt: string;
    recurringPayment: string;
    invitation: string;
    invitationCode: string;
}

export const HOUSEHOLD_ID_FIELDS = [
    "group",
    "emptyGroup",
    "expense",
    "participation",
    "settlement",
    "loan",
    "investment",
    "shoppingList",
    "shoppingItem",
    "notification",
    "owner",
    "member",
    "spare",
    "loner",
    "category",
    "ownCategory",
    "personalCategory",
    "account",
    "spareAccount",
    "movement",
    "card",
    "purchase",
    "contact",
    "debtContact",
    "archivedContact",
    "feedback",
    "releaseNote",
    "supportRequest",
    "debt",
    "householdDebt",
    "recurringPayment",
    "invitation",
] as const satisfies readonly (keyof HouseholdIds)[];

export type IdField = keyof HouseholdIds;

export interface World {
    harness: BolaHarness;
    // Hogar A: lo que se prueba. Hogar B: el hogar del ajeno, con la misma forma.
    ids: HouseholdIds;
    foreign: HouseholdIds;
    tokens: Record<Actor, string | undefined>;
    userIds: Record<Exclude<Actor, "anonymous">, string>;
}

type Json = Record<string, unknown>;

export async function call(
    harness: BolaHarness,
    method: string,
    path: string,
    token: string | undefined,
    body?: unknown,
): Promise<{ status: number; body: Json }> {
    const response = await harness.send(method, path, { token, body });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
}

async function ok(
    harness: BolaHarness,
    expected: number,
    method: string,
    path: string,
    token: string | undefined,
    body?: unknown,
): Promise<Json> {
    const reply = await call(harness, method, path, token, body);
    if (reply.status !== expected) {
        throw new Error(`seed ${method} ${path}: ${String(reply.status)} ${JSON.stringify(reply.body)}`);
    }
    return reply.body;
}

const text = (value: unknown): string => String(value);

interface Cast {
    owner: User;
    member: User;
    spare: User;
    loner: User;
    token: string;
}

async function seedHousehold(
    harness: BolaHarness,
    cast: Cast,
    category: string,
    extraMembers: { user: User; role: string }[],
    budgetMonth: string,
): Promise<HouseholdIds> {
    const { owner, member, spare, loner, token } = cast;
    const group = text((await ok(harness, 201, "POST", "/api/v1/grupohogares", token, { name: "Casa" })).id);
    for (const { user, role } of [{ user: member, role: "MEMBER" }, { user: spare, role: "MEMBER" }, ...extraMembers]) {
        await harness.repos.groupMembershipRepository.insert(
            new GroupMembership({ groupId: group, userId: user.id, role: GroupRole[role as keyof typeof GroupRole] }),
        );
    }
    const invitationCode = generateInvitationCode();
    const invitation = HouseholdInvitation.issue({
        id: randomUUID(),
        groupId: group,
        createdBy: owner.id,
        role: GroupRole.MEMBER,
        codeHash: hashInvitationCode(invitationCode),
        now: new Date(),
    });
    await harness.repos.householdInvitationRepository.insert(invitation);
    const emptyGroup = text((await ok(harness, 201, "POST", "/api/v1/grupohogares", token, { name: "Vacio" })).id);
    const ownCategory = text(
        (await ok(harness, 201, "POST", `/api/v1/grupos/${group}/categorias`, token, { name: "Mascotas" })).id,
    );
    const personalCategory = text(
        (await ok(harness, 201, "POST", "/api/v1/categorias", token, { name: "Gimnasio" })).id,
    );
    const expense = text(
        (
            await ok(harness, 201, "POST", "/api/v1/gastos", token, {
                groupId: group,
                categoryId: category,
                description: "Compra",
                amountInCents: 1000,
                split: [
                    { userId: owner.id, amountInCents: 700 },
                    { userId: member.id, amountInCents: 300 },
                ],
            })
        ).id,
    );
    const shares = (await ok(harness, 200, "GET", `/api/v1/participaciongastos?expenseId=${expense}`, token)).data as {
        id: string;
        userId: string;
    }[];
    const participation = text(shares.find((share) => share.userId === owner.id)?.id);
    const settlement = text(
        (
            await ok(harness, 201, "POST", "/api/v1/liquidaciones", token, {
                groupId: group,
                fromUserId: member.id,
                toUserId: owner.id,
                amountInCents: 40,
            })
        ).id,
    );
    // El prestatario es el miembro del mundo: es quien puede abonar sin ser gestor.
    const loan = text(
        (
            await ok(harness, 201, "POST", "/api/v1/prestamos", token, {
                groupId: group,
                lenderId: owner.id,
                borrowerId: member.id,
                amountInCents: 500,
                description: "Prestamo",
            })
        ).id,
    );
    // Acreedor: el propietario; deudor: el miembro del mundo, que es quien puede disputar sin ser gestor.
    const householdDebt = text(
        (
            await ok(harness, 201, "POST", "/api/v1/deudas-hogar", token, {
                groupId: group,
                debtorId: member.id,
                concept: "Super",
                amountInCents: 300,
                source: { type: "NEW_EXPENSE", categoryId: category, description: "Super", spentInCents: 1000 },
            })
        ).id,
    );
    const investment = text(
        (await ok(harness, 201, "POST", "/api/v1/inversiones", token, { groupId: group, name: "Fondo" })).id,
    );
    const shoppingList = text(
        (await ok(harness, 201, "POST", "/api/v1/listas-compras", token, { groupId: group, name: "Super" })).id,
    );
    const shoppingItem = text(
        (await ok(harness, 201, "POST", `/api/v1/listas-compras/${shoppingList}/items`, token, { name: "Leche" })).id,
    );
    await ok(harness, 201, "POST", "/api/v1/presupuestos", token, {
        groupId: group,
        categoryId: category,
        limitAmountInCents: 10000,
        periodStart: `${budgetMonth}-01T00:00:00Z`,
        periodEnd: `${budgetMonth}-28T00:00:00Z`,
    });
    const history = (await ok(harness, 200, "GET", `/api/v1/liquidaciones/${settlement}/historial`, token)).data as {
        id: string;
    }[];
    const notification = Notification.create({
        id: randomUUID(),
        userId: owner.id,
        type: NotificationType.SETTLEMENT_CREATED,
        settlementId: settlement,
        groupId: group,
        historyEntryId: history[0].id,
        actorUserId: member.id,
        amountInCents: 40,
        message: "Nueva liquidacion pendiente.",
    });
    const memberNotification = Notification.create({
        id: randomUUID(),
        userId: member.id,
        type: NotificationType.SETTLEMENT_CREATED,
        settlementId: settlement,
        groupId: group,
        historyEntryId: history[0].id,
        actorUserId: owner.id,
        amountInCents: 40,
        message: "Nueva liquidacion registrada.",
    });
    await harness.repos.notificationRepository.createMany([notification, memberNotification]);

    const account = text(
        (await ok(harness, 201, "POST", "/api/v1/cuentas", token, { name: "Cartera", type: "CASH" })).id,
    );
    const spareAccount = text(
        (await ok(harness, 201, "POST", "/api/v1/cuentas", token, { name: "Ahorro", type: "DEBIT" })).id,
    );
    const movement = text(
        (
            await ok(harness, 201, "POST", `/api/v1/cuentas/${account}/movimientos`, token, {
                type: "INCOME",
                amountInCents: 10_000,
                description: "Nomina",
            })
        ).id,
    );
    const card = Account.create({
        id: randomUUID(),
        userId: owner.id,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 100_000,
        cutOffDay: 10,
        paymentDueDays: 20,
    });
    // Comprada «ayer» con su reserva: pagar el ciclo en curso es posible hoy sin depender del dia real.
    const yesterday = addDays(todayIn(new Date(), DEFAULT_TIME_ZONE), -1);
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: card.id,
        description: "Laptop",
        totalAmountInCents: 12_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 1_000,
        schedule: { chargeDay: 10, today: yesterday, cycle: null },
    });
    card.reserveCredit(purchase.remainingDebt);
    await harness.repos.accountRepository.save(card);
    await harness.repos.installmentPurchaseRepository.save(purchase);
    // Un movimiento ligado a la compra: cancelarla ya no lo borra, pero el estado de la compra cambia la huella.
    await harness.repos.movementRepository.save(
        Movement.create({
            id: randomUUID(),
            accountId: card.id,
            type: MovementType.EXPENSE,
            amountInCents: 1_000,
            description: "Laptop 1/12",
            installmentPurchaseId: purchase.id,
        }),
    );
    const contact = text(
        (await ok(harness, 201, "POST", "/api/v1/contactos", token, { name: "Luis", email: "luis@example.com" })).id,
    );
    const archivedContact = text((await ok(harness, 201, "POST", "/api/v1/contactos", token, { name: "Marta" })).id);
    await ok(harness, 200, "POST", `/api/v1/contactos/${archivedContact}/archivar`, token, {});
    await ok(harness, 201, "POST", `/api/v1/cuentas/${account}/movimientos`, token, {
        type: "INCOME",
        amountInCents: 100,
        description: "Reserva",
        date: "2026-01-01T12:00:00.000Z",
    });
    const debtContact = text((await ok(harness, 201, "POST", "/api/v1/contactos", token, { name: "Eva" })).id);
    const debt = text(
        (
            await ok(harness, 201, "POST", "/api/v1/deudas-personales", token, {
                contactId: debtContact,
                concept: "Cena",
                amountInCents: 100,
                source: {
                    type: "NEW_EXPENSE",
                    accountId: account,
                    spentInCents: 100,
                    description: "Cena",
                    date: "2026-01-15T12:00:00.000Z",
                },
            })
        ).id,
    );
    const receivable = await ok(harness, 200, "GET", `/api/v1/contactos/${debtContact}/por-cobrar`, token);
    const receivableSnapshot = text(receivable.snapshot);
    const recurringPayment = text(
        (
            await ok(harness, 201, "POST", "/api/v1/pagos-recurrentes", token, {
                name: "Internet",
                amountInCents: 1,
                frequency: "MONTHLY",
                payDay: 12,
                startDate: "2026-01-01",
                accountId: account,
            })
        ).id,
    );
    const feedback = Feedback.create({
        id: randomUUID(),
        userId: owner.id,
        type: FeedbackType.BUG,
        message: "Comentario del propietario",
        now: new Date("2026-01-15T12:00:00.000Z"),
    });
    await harness.repos.feedbackRepository.create(feedback);
    const releaseNote = newReleaseNote({ date: nextReleaseNoteDate() });
    await harness.repos.releaseNoteRepository.create(releaseNote);
    // Publicada tras crear las cuentas: sin ella, marcar la vista no cambiaría nada observable.
    await harness.repos.releaseNoteRepository.create(
        publishedNote(new Date().toISOString(), { date: nextReleaseNoteDate() }),
    );
    const supportRequest = SupportRequest.emailChange({
        id: randomUUID(),
        userId: loner.id,
        requestedBy: owner.id,
        reason: "Solicitud sembrada de soporte",
        previousEmail: loner.email.toString(),
        newEmail: `soporte-${randomUUID()}@example.test`,
        now: new Date("2026-01-15T12:00:00.000Z"),
    });
    await harness.repos.supportRequestRepository.insert(supportRequest);
    return {
        invitation: invitation.id,
        invitationCode,
        group,
        emptyGroup,
        expense,
        participation,
        settlement,
        loan,
        householdDebt,
        investment,
        shoppingList,
        shoppingItem,
        notification: notification.id,
        owner: owner.id,
        member: member.id,
        spare: spare.id,
        loner: loner.id,
        category,
        ownCategory,
        personalCategory,
        account,
        spareAccount,
        movement,
        card: card.id,
        purchase: purchase.id,
        contact,
        debtContact,
        receivableSnapshot,
        archivedContact,
        feedback: feedback.id,
        releaseNote: releaseNote.id,
        supportRequest: supportRequest.id,
        debt,
        recurringPayment,
    };
}

// Cada mundo crea usuarios, hogares y recursos con ids propios: se pueden sembrar muchos en la misma app sin que se
// mezclen (los correos y los UUID no se repiten).
export async function seedWorld(harness: BolaHarness): Promise<World> {
    const tag = randomUUID().slice(0, 8);
    const person = async (name: string, role: UserRole = UserRole.MEMBER) => {
        const user = await harness.addUser(role, `${name}-${tag}@example.test`);
        return { user, token: await harness.tokenOf(user) };
    };
    const owner = await person("owner");
    const member = await person("member");
    const reader = await person("reader");
    const spare = await person("spare");
    const loner = await person("loner");
    const stranger = await person("stranger");
    const bMember = await person("bmember");
    const bSpare = await person("bspare");
    const bLoner = await person("bloner");
    const admin = await person("admin", UserRole.SYSTEM_ADMIN);

    const category = BASE_EXPENSE_CATEGORIES[1].id;
    const ids = await seedHousehold(
        harness,
        { owner: owner.user, member: member.user, spare: spare.user, loner: loner.user, token: owner.token },
        category,
        [{ user: reader.user, role: "READER" }],
        "2026-01",
    );
    const foreign = await seedHousehold(
        harness,
        { owner: stranger.user, member: bMember.user, spare: bSpare.user, loner: bLoner.user, token: stranger.token },
        category,
        [],
        "2026-01",
    );
    return {
        harness,
        ids,
        foreign,
        tokens: {
            owner: owner.token,
            member: member.token,
            reader: reader.token,
            stranger: stranger.token,
            admin: admin.token,
            anonymous: undefined,
        },
        userIds: {
            owner: owner.user.id,
            member: member.user.id,
            reader: reader.user.id,
            stranger: stranger.user.id,
            admin: admin.user.id,
        },
    };
}
