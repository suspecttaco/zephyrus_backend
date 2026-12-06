import assert from "node:assert/strict";
import type { EntitiesApp } from "./entities-support.js";
import { settlementWorld } from "./settlement-http.js";
import type { SettlementWorld } from "./settlement-http.js";

export interface SummaryWorld extends SettlementWorld {
    categoryId: string;
    otherCategoryId: string;
    spend: (
        who: SettlementWorld["ana"],
        amountInCents: number,
        extra?: { date?: string; categoryId?: string },
    ) => Promise<string>;
}

// Hogar de settlementWorld sin gasto inicial; spend crea el gasto por HTTP (con su evento) repartido entre el pagador y beto.
export async function summaryWorld(app: EntitiesApp): Promise<SummaryWorld> {
    const world = await settlementWorld(app, 0);
    const page = await app.repos.expenseCategoryRepository.list({ page: 1, limit: 2 });
    const categoryId = page.items[0].id;
    const otherCategoryId = page.items[1].id;
    const spend: SummaryWorld["spend"] = async (who, amountInCents, extra = {}) => {
        const share = Math.max(1, Math.floor(amountInCents / 4));
        const reply = await app.call("POST", "/api/v1/gastos", who, {
            groupId: world.group.id,
            categoryId: extra.categoryId ?? categoryId,
            description: "Compra privada",
            notes: "nota privada",
            amountInCents,
            ...(extra.date === undefined ? {} : { date: extra.date }),
            split: [
                { userId: who.user.id, amountInCents: amountInCents - share },
                { userId: world.dani.user.id, amountInCents: share },
            ],
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    return { ...world, categoryId, otherCategoryId, spend };
}
