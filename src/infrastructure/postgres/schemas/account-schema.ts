import { EntitySchema } from "typeorm";
import { AccountType, PurchaseCycle } from "../../../domain/enums.js";
import { centsTransformer } from "../value-transformers.js";
import { sqlStringList } from "./sql-literals.js";

export interface AccountRow {
    id: string;
    seq?: string;
    user_id: string;
    name: string;
    type: string;
    balance_cents: number;
    credit_limit_cents: number | null;
    cut_off_day: number | null;
    payment_due_days: number | null;
    installment_reserved_cents: number;
    cut_off_day_purchase_cycle: string | null;
    created_at: Date;
}

export const accountSchema = new EntitySchema<AccountRow>({
    name: "accounts",
    tableName: "accounts",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_accounts" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        user_id: { type: "uuid" },
        name: { type: "text" },
        type: { type: "text" },
        balance_cents: { type: "bigint", transformer: centsTransformer },
        credit_limit_cents: { type: "bigint", nullable: true, transformer: centsTransformer },
        cut_off_day: { type: "smallint", nullable: true },
        payment_due_days: { type: "smallint", nullable: true },
        installment_reserved_cents: { type: "bigint", default: 0, transformer: centsTransformer },
        cut_off_day_purchase_cycle: { type: "character varying", length: 7, nullable: true },
        created_at: { type: "timestamptz" },
    },
    foreignKeys: [
        {
            name: "fk_accounts_user",
            target: "users",
            columnNames: ["user_id"],
            referencedColumnNames: ["id"],
            onDelete: "RESTRICT",
            onUpdate: "NO ACTION",
        },
    ],
    indices: [{ name: "ix_accounts_user_id", columns: ["user_id"] }],
    checks: [
        { name: "ck_accounts_type", expression: `"type" IN (${sqlStringList(Object.values(AccountType))})` },
        {
            name: "ck_accounts_credit_limit",
            expression: `("type" = 'CREDIT' AND "credit_limit_cents" IS NOT NULL AND "credit_limit_cents" > 0) OR ("type" <> 'CREDIT' AND "credit_limit_cents" IS NULL)`,
        },
        {
            name: "ck_accounts_cut_off_day",
            expression: `"cut_off_day" IS NULL OR "cut_off_day" BETWEEN 1 AND 31`,
        },
        {
            name: "ck_accounts_payment_due_days",
            expression: `"payment_due_days" IS NULL OR "payment_due_days" BETWEEN 1 AND 28`,
        },
        {
            name: "ck_accounts_payment_due_credit_cutoff",
            expression: `"payment_due_days" IS NULL OR ("type" = 'CREDIT' AND "cut_off_day" IS NOT NULL)`,
        },
        { name: "ck_accounts_balance", expression: `"type" = 'CREDIT' OR "balance_cents" >= 0` },
        { name: "ck_accounts_installment_reserved", expression: `"installment_reserved_cents" >= 0` },
        {
            name: "ck_accounts_installment_reserved_credit",
            expression: `"type" = 'CREDIT' OR "installment_reserved_cents" = 0`,
        },
        {
            name: "ck_accounts_purchase_cycle",
            expression: `"cut_off_day_purchase_cycle" IS NULL OR "cut_off_day_purchase_cycle" IN (${sqlStringList(Object.values(PurchaseCycle))})`,
        },
        {
            name: "ck_accounts_purchase_cycle_credit",
            expression: `"cut_off_day_purchase_cycle" IS NULL OR "type" = 'CREDIT'`,
        },
        {
            name: "ck_accounts_purchase_cycle_closing",
            expression: `"cut_off_day_purchase_cycle" IS DISTINCT FROM 'CLOSING' OR "cut_off_day" IS NOT NULL`,
        },
    ],
});
