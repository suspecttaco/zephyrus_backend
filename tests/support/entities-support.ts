import { randomUUID } from "node:crypto";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { SettlementPayment } from "../../src/domain/entities/settlement-payment.js";
import type { User } from "../../src/domain/entities/user.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { startRbacApp } from "./rbac-support.js";
import type { AppOverrides, RbacApp } from "./rbac-support.js";
import { testFolio } from "./folio.js";

export type Body = Record<string, unknown>;

export interface Reply {
    status: number;
    headers: Headers;
    body: Body;
}

export interface Actor {
    user: User;
    token: string;
}

export interface EntitiesApp extends RbacApp {
    actor: (role?: UserRole, email?: string) => Promise<Actor>;
    call: (
        method: string,
        path: string,
        actor?: Actor,
        body?: unknown,
        headers?: Record<string, string>,
    ) => Promise<Reply>;
    seedGroup: (owner: User, members?: [User, GroupRole][]) => Promise<Group>;
    seedExpense: (props: {
        group: Group;
        paidBy: User;
        amountInCents?: number;
        split?: [User, number][];
        categoryId?: string;
    }) => Promise<Expense>;
    seedSettlement: (props: {
        group: Group;
        from: User;
        to: User;
        amountInCents?: number;
    }) => Promise<SettlementPayment>;
    firstCategoryId: () => Promise<string>;
}

export async function startEntitiesApp(overrides: AppOverrides = {}): Promise<EntitiesApp> {
    const base = await startRbacApp(overrides);
    let counter = 0;
    const actor: EntitiesApp["actor"] = async (role = UserRole.MEMBER, email) => {
        counter += 1;
        const user = await base.addUser(role, email ?? `user${String(counter)}@example.test`);
        return { user, token: await base.tokenOf(user) };
    };
    const call: EntitiesApp["call"] = async (method, path, who, body, headers) => {
        const response = await base.send(method, path, { token: who?.token, body, headers });
        const text = await response.text();
        // Las exportaciones responden un archivo, no JSON.
        const isJson = (response.headers.get("content-type") ?? "").includes("json");
        return {
            status: response.status,
            headers: response.headers,
            body: text && isJson ? (JSON.parse(text) as Body) : {},
        };
    };
    const { repos } = base;
    const firstCategoryId = async (): Promise<string> => {
        const page = await repos.expenseCategoryRepository.list({ page: 1, limit: 1 });
        return page.items[0].id;
    };
    return {
        ...base,
        actor,
        call,
        firstCategoryId,
        seedGroup: async (owner, members = []) => {
            const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: owner.id });
            await repos.groupRepository.save(group);
            await repos.groupMembershipRepository.save(
                new GroupMembership({ groupId: group.id, userId: owner.id, role: GroupRole.GROUP_ADMIN }),
            );
            for (const [user, role] of members) {
                await repos.groupMembershipRepository.save(
                    new GroupMembership({ groupId: group.id, userId: user.id, role }),
                );
            }
            return group;
        },
        seedExpense: async ({ group, paidBy, amountInCents = 1000, split, categoryId }) => {
            const expense = Expense.create({
                id: randomUUID(),
                groupId: group.id,
                folio: testFolio(),
                paidBy: paidBy.id,
                categoryId: categoryId ?? (await firstCategoryId()),
                description: "Compra",
                amountInCents,
            });
            await repos.expenseRepository.save(expense);
            for (const [user, cents] of split ?? []) {
                await repos.expenseParticipationRepository.save(
                    ExpenseParticipation.create({
                        id: randomUUID(),
                        expenseId: expense.id,
                        userId: user.id,
                        amountInCents: cents,
                    }),
                );
            }
            return expense;
        },
        seedSettlement: async ({ group, from, to, amountInCents = 500 }) => {
            const settlement = SettlementPayment.create({
                id: randomUUID(),
                groupId: group.id,
                fromUserId: from.id,
                toUserId: to.id,
                amountInCents,
            });
            await repos.settlementRepository.save(settlement);
            return settlement;
        },
    };
}

export async function withEntities(
    run: (app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startEntitiesApp(overrides);
    try {
        await run(app);
    } finally {
        await app.close();
    }
}

export function rows(body: Body): Body[] {
    return body.data as Body[];
}

export function errorCode(reply: Reply): unknown {
    return (reply.body.error as Body | undefined)?.code;
}
