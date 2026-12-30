import { EntitySchema } from "typeorm";
import { MovementCategory } from "../../../domain/enums.js";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

export interface InstallmentPurchaseRow {
    id: string;
    seq?: string;
    account_id: string;
    description: string;
    category: string | null;
    categoria_propia_id: string | null;
    total_amount_cents: number;
    total_installments: number;
    paid_installments: number;
    advanced_installments: number;
    partial_paid_cents: number;
    monthly_payment_cents: number;
    active: boolean;
    charge_day: number;
    next_charge_date: string | null;
    posted_date: string | null;
    start_date: Date;
    created_at: Date;
}

export const installmentPurchaseSchema = new EntitySchema<InstallmentPurchaseRow>({
    name: "installment_purchases",
    tableName: "installment_purchases",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_installment_purchases" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        account_id: { type: "uuid" },
        description: { type: "text" },
        category: { type: "text", nullable: true },
        categoria_propia_id: { type: "uuid", nullable: true },
        total_amount_cents: { type: "bigint", transformer: centsTransformer },
        total_installments: { type: "integer" },
        paid_installments: { type: "integer" },
        advanced_installments: { type: "integer" },
        partial_paid_cents: { type: "bigint", default: 0, transformer: centsTransformer },
        monthly_payment_cents: { type: "bigint", transformer: centsTransformer },
        active: { type: "boolean" },
        charge_day: { type: "smallint" },
        next_charge_date: { type: "date", nullable: true },
        posted_date: { type: "date", nullable: true },
        start_date: { type: "timestamptz" },
        created_at: { type: "timestamptz" },
    },
    foreignKeys: [
        {
            name: "fk_installment_purchases_account",
            target: "accounts",
            columnNames: ["account_id"],
            referencedColumnNames: ["id"],
            onDelete: "RESTRICT",
            onUpdate: "NO ACTION",
        },
        restrictForeignKey("fk_installment_purchases_categoria_propia", "categoria_propia_id", "categorias_propias"),
    ],
    indices: [
        { name: "ix_installment_purchases_account_id", columns: ["account_id"] },
        {
            name: "ix_installment_purchases_categoria_propia",
            columns: ["categoria_propia_id"],
            where: `"categoria_propia_id" IS NOT NULL`,
        },
    ],
    checks: [
        {
            name: "ck_installment_purchases_category",
            expression: `"category" IS NULL OR "category" IN (${sqlStringList(Object.values(MovementCategory))})`,
        },
        {
            name: "ck_installment_purchases_categoria_propia",
            expression: `"categoria_propia_id" IS NULL OR ("category" IS NOT NULL AND "category" = 'OTHER')`,
        },
        { name: "ck_installment_purchases_charge_day", expression: `"charge_day" BETWEEN 1 AND 31` },
        { name: "ck_installment_purchases_total_installments", expression: `"total_installments" > 0` },
        { name: "ck_installment_purchases_monthly_payment", expression: `"monthly_payment_cents" > 0` },
        { name: "ck_installment_purchases_paid", expression: `"paid_installments" >= 0` },
        { name: "ck_installment_purchases_advanced", expression: `"advanced_installments" >= 0` },
        { name: "ck_installment_purchases_partial_nonneg", expression: `"partial_paid_cents" >= 0` },
        {
            name: "ck_installment_purchases_partial_lt_monthly",
            expression: `"partial_paid_cents" < "monthly_payment_cents"`,
        },
        {
            name: "ck_installment_purchases_progress",
            expression: `"paid_installments" + "advanced_installments" <= "total_installments"`,
        },
    ],
});
