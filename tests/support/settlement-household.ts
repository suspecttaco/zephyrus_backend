import { randomUUID } from "node:crypto";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import type { SettlementEventPublisher } from "../../src/application/settlement-events.js";
import type { UnitOfWork } from "../../src/application/unit-of-work.js";
import { GetSettlementHistory } from "../../src/application/use-cases/settlements/get-settlement-history.js";
import { TransitionSettlement } from "../../src/application/use-cases/settlements/transition-settlement.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import { GroupRole, SettlementStatus, UserRole } from "../../src/domain/enums.js";
import type { ISettlementHistoryRepository } from "../../src/domain/repositories/settlement-history-repository.js";
import type { ISettlementRepository } from "../../src/domain/repositories/settlement-repository.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";

export const PATH_TO: Record<SettlementStatus, SettlementStatus[]> = {
    [SettlementStatus.CALCULATED_PENDING]: [],
    [SettlementStatus.NOTIFIED]: [SettlementStatus.NOTIFIED],
    [SettlementStatus.PAID_UNDER_REVIEW]: [SettlementStatus.NOTIFIED, SettlementStatus.PAID_UNDER_REVIEW],
    [SettlementStatus.VERIFIED_SETTLED]: [
        SettlementStatus.NOTIFIED,
        SettlementStatus.PAID_UNDER_REVIEW,
        SettlementStatus.VERIFIED_SETTLED,
    ],
    [SettlementStatus.CANCELLED]: [SettlementStatus.CANCELLED],
};

export interface Person {
    id: string;
    context: AuthenticatedContext;
}

export type SettlementHousehold = Awaited<ReturnType<typeof settlementHousehold>>;

function person(role: UserRole): Person {
    const id = randomUUID();
    return { id, context: { ownerUserId: id, role } };
}

export async function settlementHousehold(repos = createMemoryRepositories({ seedCatalog: false })) {
    const people = {
        debtor: person(UserRole.MEMBER),
        creditor: person(UserRole.MEMBER),
        admin: person(UserRole.MEMBER),
        third: person(UserRole.MEMBER),
        reader: person(UserRole.MEMBER),
        outsider: person(UserRole.MEMBER),
        globalAdmin: person(UserRole.HOUSEHOLD_ADMIN),
        globalReader: person(UserRole.READER),
    };
    const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: people.admin.id });
    await repos.groupRepository.save(group);
    const roles: [Person, GroupRole][] = [
        [people.admin, GroupRole.GROUP_ADMIN],
        [people.debtor, GroupRole.MEMBER],
        [people.creditor, GroupRole.MEMBER],
        [people.third, GroupRole.MEMBER],
        [people.reader, GroupRole.READER],
    ];
    for (const [member, role] of roles) {
        await repos.groupMembershipRepository.save(new GroupMembership({ groupId: group.id, userId: member.id, role }));
    }
    const ledger = new CrossBalanceLedger(repos.crossBalanceRepository);
    const access = (settlements: ISettlementRepository = repos.settlementRepository) => ({
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        settlements,
    });
    const transitioner = (
        overrides: {
            settlements?: ISettlementRepository;
            history?: ISettlementHistoryRepository;
            ledger?: CrossBalanceLedger;
            unitOfWork?: UnitOfWork;
            events?: Pick<SettlementEventPublisher, "publish">;
        } = {},
    ) =>
        new TransitionSettlement(
            access(overrides.settlements),
            overrides.history ?? repos.settlementHistoryRepository,
            overrides.ledger ?? ledger,
            overrides.unitOfWork ?? repos.unitOfWork,
            undefined,
            overrides.events,
        );
    const transition = transitioner();
    const historyReader = new GetSettlementHistory(access(), repos.settlementHistoryRepository);

    const seed = async (status: SettlementStatus = SettlementStatus.CALCULATED_PENDING, amountInCents = 100) => {
        let settlement = SettlementPayment.create({
            id: randomUUID(),
            groupId: group.id,
            fromUserId: people.debtor.id,
            toUserId: people.creditor.id,
            amountInCents,
        });
        for (const step of PATH_TO[status]) settlement = settlement.transitionTo(step, new Date());
        await repos.settlementRepository.save(settlement);
        return settlement;
    };
    const owe = (cents: number) =>
        ledger.record({ groupId: group.id, paidBy: people.creditor.id }, [
            { userId: people.debtor.id, amount: Money.fromCents(cents) },
        ]);
    const balance = async (): Promise<number[]> =>
        (await repos.crossBalanceRepository.findByGroup(group.id)).map((row) => Math.abs(row.amount.amountInCents));
    const history = async (settlementId: string) =>
        (await repos.settlementHistoryRepository.findBySettlement(settlementId)).map((entry) => ({
            from: entry.fromStatus,
            to: entry.toStatus,
            actor: entry.actorUserId,
            notes: entry.notes,
        }));
    return {
        repos,
        people,
        group,
        ledger,
        access,
        transitioner,
        transition,
        historyReader,
        seed,
        owe,
        balance,
        history,
    };
}
