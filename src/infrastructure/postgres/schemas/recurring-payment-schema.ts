import { EntitySchema } from "typeorm";
import { MovementCategory, RecurringFrequency } from "../../../domain/enums.js";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

export interface RecurringPaymentRow {
    id: string;
    user_id: string;
    account_id: string;
    name: string;
    amount_cents: number;
    frequency: string;
    pay_day: number;
    pay_month: number | null;
    start_date: string;
    category: string | null;
    categoria_propia_id: string | null;
    processing_days: number;
    created_at: Date;
    updated_at: Date;
}

export const recurringPaymentSchema = new EntitySchema<RecurringPaymentRow>({
    name: "pagos_recurrentes",
    tableName: "pagos_recurrentes",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_pagos_recurrentes" },
        user_id: { type: "uuid" },
        account_id: { type: "uuid" },
        name: { type: "text" },
        amount_cents: { type: "bigint", transformer: centsTransformer },
        frequency: { type: "text" },
        pay_day: { type: "integer" },
        pay_month: { type: "integer", nullable: true },
        start_date: { type: "date" },
        category: { type: "text", nullable: true },
        categoria_propia_id: { type: "uuid", nullable: true },
        processing_days: { type: "integer", default: 0 },
        created_at: { type: "timestamptz" },
        updated_at: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_pagos_recurrentes_user", "user_id", "users"),
        restrictForeignKey("fk_pagos_recurrentes_account", "account_id", "accounts"),
        restrictForeignKey("fk_pagos_recurrentes_categoria_propia", "categoria_propia_id", "categorias_propias"),
    ],
    indices: [
        { name: "ix_pagos_recurrentes_user_id", columns: ["user_id"] },
        { name: "ix_pagos_recurrentes_account_id", columns: ["account_id"] },
        {
            name: "ix_pagos_recurrentes_categoria_propia",
            columns: ["categoria_propia_id"],
            where: `"categoria_propia_id" IS NOT NULL`,
        },
    ],
    checks: [
        { name: "ck_pagos_recurrentes_name", expression: `char_length(btrim("name")) BETWEEN 1 AND 200` },
        { name: "ck_pagos_recurrentes_amount", expression: `"amount_cents" > 0` },
        {
            name: "ck_pagos_recurrentes_frequency",
            expression: `"frequency" IN (${sqlStringList(Object.values(RecurringFrequency))})`,
        },
        { name: "ck_pagos_recurrentes_pay_day", expression: `"pay_day" BETWEEN 1 AND 31` },
        { name: "ck_pagos_recurrentes_weekly_day", expression: `"frequency" <> 'WEEKLY' OR "pay_day" <= 7` },
        {
            name: "ck_pagos_recurrentes_pay_month",
            expression: `("frequency" = 'YEARLY') = ("pay_month" IS NOT NULL) AND ("pay_month" IS NULL OR "pay_month" BETWEEN 1 AND 12)`,
        },
        { name: "ck_pagos_recurrentes_processing", expression: `"processing_days" BETWEEN 0 AND 10` },
        {
            name: "ck_pagos_recurrentes_category",
            expression: `"category" IS NULL OR "category" IN (${sqlStringList(Object.values(MovementCategory))})`,
        },
        { name: "ck_pagos_recurrentes_updated", expression: `"updated_at" >= "created_at"` },
        {
            name: "ck_pagos_recurrentes_categoria_propia",
            expression: `"categoria_propia_id" IS NULL OR ("category" IS NOT NULL AND "category" = 'OTHER')`,
        },
    ],
});
