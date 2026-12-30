import { MAX_ACTIVE_CATEGORIES, MAX_OWN_CATEGORY_ROWS } from "../domain/category-list.js";
import { ResourceLimitError } from "../domain/errors.js";
import type { LimitedResource } from "../domain/errors.js";

export type ResourceLimits = Readonly<Record<LimitedResource, number>>;

export const DEFAULT_RESOURCE_LIMITS: ResourceLimits = {
    accounts: 30,
    households: 10,
    installment_purchases: 100,
    household_members: 20,
    household_invitations: 10,
    budgets: 100,
    shopping_lists: 100,
    shopping_list_items: 200,
    loans: 100,
    investments: 50,
    contacts_active: 200,
    contacts_total: 1000,
    recurring_payments: 100,
    personal_debts: 500,
    household_debts: 200,
    household_debts_per_creditor: 100,
    personal_debt_collections: 200,
    household_debt_collections: 100,
    household_categories: MAX_ACTIVE_CATEGORIES,
    household_categories_total: MAX_OWN_CATEGORY_ROWS,
    personal_categories: MAX_ACTIVE_CATEGORIES,
    personal_categories_total: MAX_OWN_CATEGORY_ROWS,
};

export function assertWithinLimit(resource: LimitedResource, used: number, limits: ResourceLimits): void {
    if (used >= limits[resource]) throw new ResourceLimitError(resource, limits[resource]);
}
