import { randomUUID } from "node:crypto";
import { DELETED_USER_NAME } from "../domain/entities/user.js";
import type { User } from "../domain/entities/user.js";
import type { Group } from "../domain/entities/group.js";
import type { Notification } from "../domain/entities/notification.js";
import { GroupMembership } from "../domain/entities/group-membership.js";
import { RefreshRevocationReason } from "../domain/entities/refresh-session.js";
import { GroupRole, UserRole } from "../domain/enums.js";
import type { HouseholdDebtNotificationType, ReminderNotificationType } from "../domain/enums.js";
import { AccountDeletionBlockedError, NotFoundError } from "../domain/errors.js";
import type { AccountDeletionBlockReason } from "../domain/errors.js";
import { householdDebtMessage, reminderDaysUntilDue, reminderMessage } from "../domain/notification-message.js";
import type { IAccountRepository } from "../domain/repositories/account-repository.js";
import type { IAccountTokenRepository } from "../domain/repositories/account-token-repository.js";
import type { IAuditLogRepository } from "../domain/repositories/audit-log-repository.js";
import type { IContactRepository } from "../domain/repositories/contact-repository.js";
import type { IDebtCollectionRepository } from "../domain/repositories/debt-collection-repository.js";
import type { IEventRepository } from "../domain/repositories/event-repository.js";
import type { IExpenseRequestRepository } from "../domain/repositories/expense-request-repository.js";
import type { IFeedbackRepository } from "../domain/repositories/feedback-repository.js";
import type { IGroupMembershipRepository } from "../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../domain/repositories/group-repository.js";
import type { IHouseholdDebtRepository } from "../domain/repositories/household-debt-repository.js";
import type { IInstallmentPurchaseRepository } from "../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../domain/repositories/movement-repository.js";
import type { INotificationRepository } from "../domain/repositories/notification-repository.js";
import type { IOwnCategoryRepository } from "../domain/repositories/own-category-repository.js";
import type { IPersonalDebtRepository } from "../domain/repositories/personal-debt-repository.js";
import type { IRecurringPaymentRepository } from "../domain/repositories/recurring-payment-repository.js";
import type { IReleaseNoteRepository } from "../domain/repositories/release-note-repository.js";
import type { IRefreshSessionRepository } from "../domain/repositories/refresh-session-repository.js";
import type { ISupportRequestRepository } from "../domain/repositories/support-request-repository.js";
import type { IUserPreferencesRepository } from "../domain/repositories/user-preferences-repository.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";
import type { AccountEmailDispatcher } from "./account-email.js";
import { isLastHouseholdAdmin } from "./household-admins.js";
import type { PasswordHasher } from "./password-hasher.js";
import type { SecurityAuditRecorder } from "./security-audit-recorder.js";
import type { SubjectFingerprint } from "./security-subject-fingerprint.js";
import type { AccessTokenRef, SessionRevoker } from "./session-revoker.js";
import type { UnitOfWork } from "./unit-of-work.js";
import { memberDependency } from "./use-cases/members/group-dependents.js";
import type { MemberDependencyRepositories } from "./use-cases/members/group-dependents.js";

export interface GroupBlockerSources {
    users: Pick<IUserRepository, "findByIds">;
    groups: Pick<IGroupRepository, "findById">;
    memberships: Pick<IGroupMembershipRepository, "findByUser" | "findByGroup">;
}

export interface GroupStanding {
    group: Group;
    membership: GroupMembership;
    // Queda alguien más con la cuenta viva.
    shared: boolean;
    soleAdmin: boolean;
}

// Solo hogares no eliminados, por id: es el orden en que se bloquean.
export async function groupStandings(sources: GroupBlockerSources, userId: string): Promise<GroupStanding[]> {
    const memberships = await sources.memberships.findByUser(userId);
    memberships.sort((a, b) => (a.groupId < b.groupId ? -1 : 1));
    const standings: GroupStanding[] = [];
    for (const membership of memberships) {
        const group = await sources.groups.findById(membership.groupId);
        if (!group) continue;
        const members = await sources.memberships.findByGroup(group.id);
        const others = members.filter((member) => member.userId !== userId);
        const users = await sources.users.findByIds(others.map((member) => member.userId));
        const alive = new Set(users.filter((user) => !user.isDeleted()).map((user) => user.id));
        const remaining = others.filter((member) => alive.has(member.userId));
        const shared = remaining.length > 0;
        const soleAdmin =
            shared &&
            membership.isAdmin() &&
            (!remaining.some((member) => member.isAdmin()) || (await isLastHouseholdAdmin(sources, group.id, userId)));
        standings.push({ group, membership, shared, soleAdmin });
    }
    return standings;
}

export interface AccountErasureRepositories extends MemberDependencyRepositories {
    users: IUserRepository;
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    accounts: IAccountRepository;
    movements: IMovementRepository;
    purchases: IInstallmentPurchaseRepository;
    recurringPayments: IRecurringPaymentRepository;
    contacts: IContactRepository;
    personalDebts: IPersonalDebtRepository;
    debtCollections: IDebtCollectionRepository;
    householdDebts: IHouseholdDebtRepository;
    debts: IHouseholdDebtRepository;
    notifications: INotificationRepository;
    preferences: Pick<IUserPreferencesRepository, "deleteByUser">;
    feedback: Pick<IFeedbackRepository, "deleteByUser">;
    releaseNotes: Pick<IReleaseNoteRepository, "deleteSeenByUser">;
    supportRequests: Pick<ISupportRequestRepository, "deleteByUser">;
    sessions: Pick<IRefreshSessionRepository, "deleteByUser">;
    accountTokens: Pick<IAccountTokenRepository, "deleteByUser">;
    expenseRequests: Pick<IExpenseRequestRepository, "deleteByUser">;
    categories: Pick<IOwnCategoryRepository, "deleteByUser">;
    events: Pick<IEventRepository, "eraseActor">;
    auditLogs: Pick<IAuditLogRepository, "eraseActor">;
}

export interface AccountErasureDependencies {
    repositories: AccountErasureRepositories;
    unitOfWork: UnitOfWork;
    revoker: SessionRevoker;
    passwords: Pick<PasswordHasher, "hash">;
    subjects: Pick<SubjectFingerprint, "of">;
    dispatcher: AccountEmailDispatcher;
    audit: SecurityAuditRecorder;
    now: () => Date;
    onErased?: (userId: string) => void;
}

interface Erased {
    previous: User;
    revoked: AccessTokenRef[];
}

export class AccountErasure {
    constructor(private readonly deps: AccountErasureDependencies) {}

    // `confirm` corre bajo los bloqueos y antes de cualquier escritura: si lanza, no queda nada.
    async erase(input: {
        userId: string;
        actorId: string;
        // IP de quien lo pide; solo se guarda si el borrado se rechaza.
        ipAddress?: string | null;
        confirm?: (user: User) => Promise<void>;
    }): Promise<void> {
        // Hash de un secreto que se descarta: ninguna contraseña lo verifica. Fuera de la transacción por su coste.
        const unusableHash = await this.deps.passwords.hash(randomUUID());
        let erased: Erased;
        try {
            erased = await this.deps.unitOfWork.run(() => this.apply(input.userId, unusableHash, input.confirm));
        } catch (error) {
            if (error instanceof AccountDeletionBlockedError) {
                await this.deps.audit.record({
                    action: "auth.account_deletion_blocked",
                    ipAddress: input.ipAddress ?? null,
                    actorId: input.actorId,
                });
            }
            throw error;
        }
        await this.announce(erased, input.actorId);
    }

    private async apply(
        userId: string,
        unusableHash: string,
        confirm?: (user: User) => Promise<void>,
    ): Promise<Erased> {
        const { users, groups, memberships } = this.deps.repositories;
        // Administradores, hogares y usuario, en ese orden: un alta de gasto tiene el hogar y pide la fila del usuario.
        const adminIds = await users.lockIdsByRole(UserRole.SYSTEM_ADMIN);
        const locked = new Set<string>();
        const lockGroups = async () => {
            const ids = (await memberships.findByUser(userId)).map((membership) => membership.groupId).sort();
            for (const id of ids) {
                if (locked.has(id)) continue;
                await groups.lockForUpdate(id);
                locked.add(id);
            }
        };
        await lockGroups();
        const user = await users.findByIdForUpdate(userId);
        if (!user || user.isDeleted()) throw new NotFoundError("user not found");
        // Un alta de miembro confirmada antes de tomar la fila también cuenta.
        await lockGroups();

        const standings = await groupStandings(this.deps.repositories, user.id);
        const blocker = blockerOf(user, adminIds, standings);
        if (blocker) throw blocker;
        await confirm?.(user);

        const revoked = await this.deps.revoker.revokeAllForUser(user.id, RefreshRevocationReason.USER_DELETED);
        await this.leaveGroups(user.id, standings);
        await this.purgePrivateData(user.id);
        await this.renameInNotifications(user.id);
        await this.deps.repositories.events.eraseActor(user.id);
        await this.deps.repositories.auditLogs.eraseActor(user.id, this.deps.subjects.of(user.email.toString()));
        await users.save(await this.anonymized(user, unusableHash));
        return { previous: user, revoked };
    }

    // Una fila ajena que ya ocupe la dirección reservada no puede impedir el borrado.
    private async anonymized(user: User, unusableHash: string): Promise<User> {
        const at = this.deps.now();
        const gone = user.anonymize(at, unusableHash);
        const holder = await this.deps.repositories.users.findByEmail(gone.email.toString());
        if (!holder || holder.id === user.id) return gone;
        return user.anonymize(at, unusableHash, `${user.id}.${randomUUID()}`);
    }

    private async leaveGroups(userId: string, standings: readonly GroupStanding[]): Promise<void> {
        const { repositories } = this.deps;
        const live = new Map(standings.map((standing) => [standing.group.id, standing]));
        for (const membership of await repositories.memberships.findByUser(userId)) {
            if (await memberDependency(repositories, membership.groupId, userId)) {
                await repositories.memberships.save(
                    GroupMembership.restore({
                        groupId: membership.groupId,
                        userId,
                        role: GroupRole.MEMBER,
                        joinedAt: membership.joinedAt,
                    }),
                );
            } else {
                await repositories.memberships.remove(membership.groupId, userId);
            }
            if (live.get(membership.groupId)?.shared === false) {
                // Misma fuente de hora que la creación y la baja de hogares.
                await repositories.groups.softDelete(membership.groupId, new Date());
            }
        }
    }

    // El orden sigue a las claves foráneas: quien cita se borra antes que lo citado.
    private async purgePrivateData(userId: string): Promise<void> {
        const repos = this.deps.repositories;
        const found = await repos.accounts.findByUser(userId);
        const accountIds = found.map((account) => account.id);
        await repos.accounts.findForUpdate(accountIds);
        await repos.notifications.deleteByUser(userId);
        await repos.movements.deleteByAccounts(accountIds, "collections");
        await repos.debtCollections.deleteByDebts(await repos.personalDebts.findIdsByCreditor(userId));
        await repos.personalDebts.deleteByCreditor(userId);
        await repos.movements.deleteByAccounts(accountIds, "all");
        await repos.recurringPayments.deleteByUser(userId);
        await repos.purchases.deleteByAccounts(accountIds);
        await repos.categories.deleteByUser(userId);
        await repos.contacts.deleteByUser(userId);
        await repos.accounts.deleteByUser(userId);
        await repos.preferences.deleteByUser(userId);
        await repos.feedback.deleteByUser(userId);
        await repos.releaseNotes.deleteSeenByUser(userId);
        await repos.supportRequests.deleteByUser(userId);
        await repos.expenseRequests.deleteByUser(userId);
        await repos.sessions.deleteByUser(userId);
        await repos.accountTokens.deleteByUser(userId);
    }

    private async renameInNotifications(userId: string): Promise<void> {
        const { householdDebts, notifications } = this.deps.repositories;
        const received = await notifications.findByHouseholdDebts(await householdDebts.findIdsInvolving(userId));
        await notifications.saveMessages(
            received.map((notification) => notification.withMessage(messageWithoutName(notification))),
        );
    }

    private async announce({ previous, revoked }: Erased, actorId: string): Promise<void> {
        const { revoker, dispatcher, audit, onErased } = this.deps;
        await revoker.blacklist(revoked);
        onErased?.(previous.id);
        if (previous.emailVerifiedAt) {
            await dispatcher.dispatch({
                kind: "account_deleted",
                userId: previous.id,
                previousEmail: previous.email.toString(),
            });
        }
        await audit.record({ action: "auth.account_deleted", ipAddress: null, actorId, entityId: previous.id });
    }
}

// Las del hogar son avisos de hechos o recordatorios, y cada familia tiene su plantilla.
function messageWithoutName(notification: Notification): string {
    const { type, amountInCents, dueDate, message } = notification;
    if (amountInCents === null) return message;
    if (dueDate === null) {
        return householdDebtMessage(type as HouseholdDebtNotificationType, DELETED_USER_NAME, amountInCents);
    }
    return reminderMessage(type as ReminderNotificationType, {
        name: DELETED_USER_NAME,
        amountInCents,
        dueDate,
        daysUntilDue: reminderDaysUntilDue(message),
    });
}

function blockerOf(
    user: User,
    adminIds: readonly string[],
    standings: readonly GroupStanding[],
): AccountDeletionBlockedError | null {
    const first = blockReasons(user, adminIds, standings).at(0);
    return first ? new AccountDeletionBlockedError(...first) : null;
}

export function blockReasons(
    user: User,
    adminIds: readonly string[],
    standings: readonly GroupStanding[],
): [AccountDeletionBlockReason, string[]][] {
    const reasons: [AccountDeletionBlockReason, string[]][] = [];
    if (user.role === UserRole.SYSTEM_ADMIN && adminIds.length <= 1) reasons.push(["last_system_admin", []]);
    const orphaned = standings.filter((standing) => standing.soleAdmin).map((standing) => standing.group.id);
    if (orphaned.length > 0) reasons.push(["last_group_admin", orphaned]);
    return reasons;
}
