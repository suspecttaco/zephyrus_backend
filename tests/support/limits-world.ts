import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import type { LimitedResource } from "../../src/domain/errors.js";
import type { TestApp } from "../helpers.js";
import { DEMO_FIXTURE_USER_ID, readJson } from "../helpers.js";
import { makeUser } from "./auth-support.js";

export type Body = Record<string, unknown>;

export interface Reply {
    status: number;
    body: Body;
    headers: Headers;
}

export async function send(app: TestApp, method: string, path: string, body?: unknown): Promise<Reply> {
    const response = await app.api(path, {
        method,
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? (JSON.parse(text) as Body) : {} };
}

export async function created(app: TestApp, path: string, body: unknown): Promise<string> {
    const reply = await send(app, "POST", path, body);
    assert.equal(reply.status, 201, `${path} ${JSON.stringify(reply.body)}`);
    return String(reply.body.id);
}

export function assertLimitReached(reply: Reply, resource: LimitedResource, limit: number): void {
    assert.equal(reply.status, 409, JSON.stringify(reply.body));
    const error = reply.body.error as { code: string; details: Body[] };
    assert.equal(error.code, "limit_reached");
    assert.deepEqual(
        error.details.map((detail) => [detail.field, detail.reason, detail.resource, detail.limit]),
        [["limit", "limit_reached", resource, limit]],
    );
}

export async function total(app: TestApp, path: string): Promise<number> {
    const response = await app.api(path);
    assert.equal(response.status, 200, path);
    const body = await readJson(response);
    if (Array.isArray(body)) return body.length;
    return typeof body.total === "number" ? body.total : (body.data as unknown[]).length;
}

export async function addUser(app: TestApp): Promise<string> {
    const user = makeUser({ id: randomUUID(), role: UserRole.MEMBER });
    await app.repos.userRepository.save(user);
    return user.id;
}

export async function addCategory(app: TestApp): Promise<string> {
    const category = ExpenseCategory.create({ id: randomUUID(), name: `Cat ${randomUUID().slice(0, 8)}` });
    await app.repos.expenseCategoryRepository.save(category);
    return category.id;
}

export const cashAccount = (name = "Efectivo"): Body => ({ name, type: "CASH" });

export const card = (name = "Tarjeta"): Body => ({
    name,
    type: "CREDIT",
    creditLimitInCents: 1_000_000,
    cutOffDay: 10,
});

export const purchase = (accountId: string): Body => ({
    accountId,
    description: "Televisor",
    totalAmountInCents: 6_000,
    totalInstallments: 6,
    monthlyPaymentInCents: 1_000,
});

export const budget = (groupId: string, categoryId: string, year = 2030): Body => ({
    groupId,
    categoryId,
    limitAmountInCents: 5_000,
    periodStart: `${String(year)}-01-01T00:00:00Z`,
    periodEnd: `${String(year)}-01-28T00:00:00Z`,
});

export const loan = (groupId: string, borrowerId: string): Body => ({
    groupId,
    lenderId: DEMO_FIXTURE_USER_ID,
    borrowerId,
    amountInCents: 500,
    description: "Prestamo",
});

export const householdDebt = (groupId: string, debtorId: string, categoryId: string): Body => ({
    groupId,
    debtorId,
    concept: "Super",
    amountInCents: 100,
    source: { type: "NEW_EXPENSE", categoryId, description: "Super", spentInCents: 500 },
});

export async function fundedCashAccount(app: TestApp): Promise<string> {
    const accountId = await created(app, "/cuentas", cashAccount());
    await created(app, `/cuentas/${accountId}/movimientos`, {
        type: "INCOME",
        amountInCents: 100_000,
        description: "Saldo",
    });
    return accountId;
}

export const personalDebt = (contactId: string, accountId: string): Body => ({
    contactId,
    concept: "Cena",
    amountInCents: 100,
    source: { type: "CASH_LOAN", accountId },
});

export async function addMember(app: TestApp, groupId: string, userId: string): Promise<void> {
    await app.repos.groupMembershipRepository.insert(new GroupMembership({ groupId, userId, role: GroupRole.MEMBER }));
}
