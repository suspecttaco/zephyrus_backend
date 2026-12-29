import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { HouseholdDebt } from "../../../domain/entities/household-debt.js";
import { HouseholdDebtStatus } from "../../../domain/enums.js";
import type { GroupRole } from "../../../domain/enums.js";
import {
    BusinessConflictError,
    ForbiddenError,
    IdempotencyConflictError,
    UnprocessableEntityError,
    UniqueConstraintViolationError,
} from "../../../domain/errors.js";
import { expenseDebtCapacity } from "../../../domain/expense-debt-capacity.js";
import { Permission } from "../../../domain/permissions.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../../domain/repositories/expense-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import { Money } from "../../../domain/value-objects/money.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import { requireUpcomingDueDate } from "../../debt-due-date.js";
import { fixedTimeZoneResolver, type TimeZoneResolver } from "../../time-zone-resolver.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { householdDebtSnapshot } from "../../event-snapshots.js";
import { fingerprintOf } from "../../fingerprint.js";
import { authorizeInGroup, authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { asReference, requireMembers } from "../../guards/group-references.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { CreateExpenseForGroup } from "../expenses/create-expense-for-group.js";
import { isManager, roleInDebt } from "./household-debt-access.js";
import type { HouseholdDebtRole } from "./household-debt-access.js";
import type { HouseholdDebtNotifier } from "./household-debt-notifier.js";
import { assertOpenCapacity, assertSafeTotal } from "./household-debt-rules.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export type CreateHouseholdDebtSource =
    | {
          type: "NEW_EXPENSE";
          categoryId: string;
          shoppingListId?: string;
          description: string;
          spentInCents: number;
          date?: Date;
          paidBy?: string;
      }
    | { type: "EXPENSE"; expenseId: string };

export interface CreateHouseholdDebtInput {
    context: AuthenticatedContext;
    groupId: string;
    debtorId: string;
    concept: string;
    notes?: string;
    amountInCents: number;
    source: CreateHouseholdDebtSource;
    dueDate?: string;
    idempotencyKey?: string;
}

export interface CreateHouseholdDebtResult {
    debt: HouseholdDebt;
    role: HouseholdDebtRole;
    replayed: boolean;
}

export class CreateHouseholdDebt {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly expenses: IExpenseRepository,
        private readonly participations: IExpenseParticipationRepository,
        private readonly debts: IHouseholdDebtRepository,
        private readonly createExpense: CreateExpenseForGroup,
        private readonly ledger: CrossBalanceLedger,
        private readonly notifier: HouseholdDebtNotifier,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: CreateHouseholdDebtInput): Promise<CreateHouseholdDebtResult> {
        const fingerprint =
            input.idempotencyKey === undefined
                ? null
                : fingerprintOf({
                      groupId: input.groupId.toLowerCase(),
                      debtorId: input.debtorId.toLowerCase(),
                      concept: input.concept.trim(),
                      notes: input.notes?.trim() ?? null,
                      amountInCents: input.amountInCents,
                      source: input.source,
                      ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
                  });
        try {
            return await this.unitOfWork.run(() => this.create(input, fingerprint));
        } catch (error) {
            if (error instanceof UniqueConstraintViolationError && input.idempotencyKey !== undefined) {
                const winner = await this.debts.findByIdempotencyKey(input.context.ownerUserId, input.idempotencyKey);
                if (winner) {
                    const { role } = await authorizeInGroup({
                        context: input.context,
                        groupId: winner.groupId,
                        permission: Permission.RESOURCE_WRITE_OWN,
                        groups: this.groups,
                        memberships: this.memberships,
                    });
                    return this.replay(winner, fingerprint, input.context.ownerUserId, role);
                }
            }
            throw error;
        }
    }

    private replay(
        existing: HouseholdDebt,
        fingerprint: string | null,
        actor: string,
        groupRole: GroupRole,
    ): CreateHouseholdDebtResult {
        if (existing.fingerprint !== fingerprint) {
            throw new IdempotencyConflictError("the idempotency key was used with a different request");
        }
        const role = roleInDebt(existing, actor, isManager(groupRole)) ?? "manager";
        return { debt: existing, role, replayed: true };
    }

    private async create(
        input: CreateHouseholdDebtInput,
        fingerprint: string | null,
    ): Promise<CreateHouseholdDebtResult> {
        const { context, source } = input;
        const actor = context.ownerUserId.toLowerCase();
        const { group, role } = await asReference(
            authorizeInGroupLocked({
                context,
                groupId: input.groupId,
                permission: Permission.RESOURCE_WRITE_OWN,
                groups: this.groups,
                memberships: this.memberships,
            }),
        );
        // Misma fila que authorizeInGroupLocked ya tomó: el libro exige su propio lock antes de escribir saldos.
        await this.ledger.lock(group.id);
        const manager = isManager(role);

        if (input.idempotencyKey !== undefined) {
            const existing = await this.debts.findByIdempotencyKey(actor, input.idempotencyKey);
            if (existing) return this.replay(existing, fingerprint, actor, role);
        }

        // Después de la repetición idempotente: una fecha que hoy es pasada no puede hacerla fallar.
        const dueDate =
            input.dueDate === undefined
                ? null
                : await requireUpcomingDueDate(this.zones, actor, input.dueDate, this.now());
        const debtorId = input.debtorId.toLowerCase();
        const creditorId = await this.resolveCreditor(input, actor, manager, group.id);
        if (debtorId === creditorId) throw new UnprocessableEntityError("a debt needs two different users");
        await requireMembers(this.memberships, group.id, [debtorId, creditorId]);
        if (source.type === "NEW_EXPENSE" && input.amountInCents > source.spentInCents) {
            throw new UnprocessableEntityError("the debt cannot exceed the expense amount");
        }
        await assertOpenCapacity(this.debts, group.id, creditorId, this.limits);

        const expenseId =
            source.type === "NEW_EXPENSE"
                ? await this.createSourceExpense(input, source, group.id, creditorId)
                : await this.reserveExistingExpense(input, source.expenseId, group.id, debtorId);

        const at = this.now();
        const debt = HouseholdDebt.create({
            id: randomUUID(),
            groupId: group.id,
            expenseId,
            creditorUserId: creditorId,
            debtorUserId: debtorId,
            createdBy: actor,
            concept: input.concept,
            notes: input.notes,
            amountInCents: input.amountInCents,
            dueDate,
            idempotencyKey: input.idempotencyKey,
            fingerprint,
            now: at,
        });
        await this.debts.save(debt);
        await this.ledger.recordDebt(group.id, debtorId, creditorId, Money.fromCents(debt.amountInCents));
        await this.notifier.notify({
            debt,
            actorId: actor,
            fact: "created",
            amountInCents: debt.amountInCents,
            at,
        });
        await this.domainEvents.record({
            type: DomainEventType.HOUSEHOLD_DEBT_CREATED,
            aggregateId: debt.id,
            groupId: group.id,
            context,
            payload: {
                expenseId,
                creditorUserId: creditorId,
                debtorUserId: debtorId,
                amountInCents: debt.amountInCents,
            },
            after: householdDebtSnapshot(debt),
        });
        return { debt, role: roleInDebt(debt, actor, manager) ?? "manager", replayed: false };
    }

    // El acreedor es siempre el pagador del gasto; quien no lo es solo puede actuar por él como gestor.
    private async resolveCreditor(
        input: CreateHouseholdDebtInput,
        actor: string,
        manager: boolean,
        groupId: string,
    ): Promise<string> {
        const { source } = input;
        if (source.type === "NEW_EXPENSE") {
            if (source.paidBy !== undefined && !manager) throw new ForbiddenError("forbidden");
            return (source.paidBy ?? actor).toLowerCase();
        }
        const expense = await this.expenses.findById(source.expenseId.toLowerCase());
        if (expense?.groupId !== groupId) {
            throw new UnprocessableEntityError("referenced entity does not exist");
        }
        if (expense.paidBy !== actor && !manager) throw new ForbiddenError("forbidden");
        return expense.paidBy;
    }

    private async createSourceExpense(
        input: CreateHouseholdDebtInput,
        source: Extract<CreateHouseholdDebtSource, { type: "NEW_EXPENSE" }>,
        groupId: string,
        creditorId: string,
    ): Promise<string> {
        const { expense } = await this.createExpense.execute({
            context: input.context,
            groupId,
            categoryId: source.categoryId,
            shoppingListId: source.shoppingListId,
            description: source.description,
            amountInCents: source.spentInCents,
            date: source.date,
            paidBy: source.paidBy,
            // El gasto sigue siendo íntegro del pagador: sin saldos cruzados propios, la deuda es lo único que se debe.
            split: [{ userId: creditorId, amountInCents: source.spentInCents }],
        });
        return expense.id;
    }

    private async reserveExistingExpense(
        input: CreateHouseholdDebtInput,
        expenseId: string,
        groupId: string,
        debtorId: string,
    ): Promise<string> {
        const id = expenseId.toLowerCase();
        const expense = await this.expenses.findById(id);
        if (expense?.groupId !== groupId) {
            throw new UnprocessableEntityError("referenced entity does not exist");
        }
        const existing = await this.debts.findByExpenseIds([id]);
        if (existing.some((debt) => debt.debtorUserId === debtorId && debt.status !== HouseholdDebtStatus.CANCELLED)) {
            throw new BusinessConflictError("the member already has a debt for this expense");
        }
        const capacity = assertSafeTotal(
            expenseDebtCapacity({
                amountInCents: expense.amount.amountInCents,
                paidBy: expense.paidBy,
                participations: (await this.participations.findByExpense(id)).map((share) => ({
                    userId: share.userId,
                    amountInCents: share.amount.amountInCents,
                })),
                openDebtsInCents: await this.debts.sumOpenByExpense(id),
            }),
        );
        if (input.amountInCents > capacity) throw new BusinessConflictError("the expense has no room for this debt");
        return id;
    }
}
