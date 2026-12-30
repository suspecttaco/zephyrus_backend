import { EntitySchema } from "typeorm";
import { MovementCategory, MovementType } from "../../../domain/enums.js";
import { centsTransformer } from "../value-transformers.js";
import { sqlStringList } from "./sql-literals.js";

export interface MovementRow {
    id: string;
    seq?: string;
    account_id: string;
    destination_account_id: string | null;
    type: string;
    amount_cents: number;
    category: string | null;
    categoria_propia_id: string | null;
    description: string;
    date: Date;
    created_at: Date;
    installment_purchase_id: string | null;
    installment_number: number | null;
    es_prestamo_efectivo: boolean;
    cobro_deuda_personal_id: string | null;
    posted_date: string | null;
    recurring_payment_id: string | null;
    occurrence_date: string | null;
    billed_at_cut_off: boolean;
}

export const movementSchema = new EntitySchema<MovementRow>({
    name: "movements",
    tableName: "movements",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_movements" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        account_id: { type: "uuid" },
        destination_account_id: { type: "uuid", nullable: true },
        type: { type: "text" },
        amount_cents: { type: "bigint", transformer: centsTransformer },
        category: { type: "text", nullable: true },
        categoria_propia_id: { type: "uuid", nullable: true },
        description: { type: "text" },
        date: { type: "timestamptz" },
        created_at: { type: "timestamptz" },
        installment_purchase_id: { type: "uuid", nullable: true },
        installment_number: { type: "integer", nullable: true },
        es_prestamo_efectivo: { type: "boolean", default: false },
        cobro_deuda_personal_id: { type: "uuid", nullable: true },
        posted_date: { type: "date", nullable: true },
        recurring_payment_id: { type: "uuid", nullable: true },
        occurrence_date: { type: "date", nullable: true },
        billed_at_cut_off: { type: "boolean", default: false },
    },
    foreignKeys: [
        {
            name: "fk_movements_account",
            target: "accounts",
            columnNames: ["account_id"],
            referencedColumnNames: ["id"],
            onDelete: "RESTRICT",
            onUpdate: "NO ACTION",
        },
        {
            name: "fk_movements_destination_account",
            target: "accounts",
            columnNames: ["destination_account_id"],
            referencedColumnNames: ["id"],
            onDelete: "RESTRICT",
            onUpdate: "NO ACTION",
        },
        {
            name: "fk_movements_installment_purchase",
            target: "installment_purchases",
            columnNames: ["installment_purchase_id"],
            referencedColumnNames: ["id"],
            onDelete: "RESTRICT",
            onUpdate: "NO ACTION",
        },
        {
            name: "fk_movements_cobro_deuda_personal",
            target: "cobros_deuda_personal",
            columnNames: ["cobro_deuda_personal_id"],
            referencedColumnNames: ["id"],
            onDelete: "RESTRICT",
            onUpdate: "NO ACTION",
        },
        {
            name: "fk_movements_recurring_payment",
            target: "pagos_recurrentes",
            columnNames: ["recurring_payment_id"],
            referencedColumnNames: ["id"],
            onDelete: "RESTRICT",
            onUpdate: "NO ACTION",
        },
        {
            name: "fk_movements_categoria_propia",
            target: "categorias_propias",
            columnNames: ["categoria_propia_id"],
            referencedColumnNames: ["id"],
            onDelete: "RESTRICT",
            onUpdate: "NO ACTION",
        },
    ],
    indices: [
        { name: "ix_movements_account_id", columns: ["account_id"] },
        { name: "ix_movements_destination_account_id", columns: ["destination_account_id"] },
        { name: "ix_movements_account_date", columns: ["account_id", "date"] },
        { name: "ix_movements_installment_purchase_id", columns: ["installment_purchase_id"] },
        {
            name: "uq_movements_cobro_deuda_personal",
            columns: ["cobro_deuda_personal_id"],
            unique: true,
            where: `"cobro_deuda_personal_id" IS NOT NULL`,
        },
        {
            name: "uq_movements_recurring_occurrence",
            columns: ["recurring_payment_id", "occurrence_date"],
            unique: true,
            where: `"recurring_payment_id" IS NOT NULL`,
        },
        {
            name: "ix_movements_categoria_propia",
            columns: ["categoria_propia_id"],
            where: `"categoria_propia_id" IS NOT NULL`,
        },
    ],
    checks: [
        { name: "ck_movements_type", expression: `"type" IN (${sqlStringList(Object.values(MovementType))})` },
        {
            name: "ck_movements_category",
            expression: `"category" IS NULL OR "category" IN (${sqlStringList(Object.values(MovementCategory))})`,
        },
        { name: "ck_movements_amount", expression: `"amount_cents" > 0` },
        {
            name: "ck_movements_transfer",
            expression: `("type" = 'TRANSFER') = ("destination_account_id" IS NOT NULL)`,
        },
        {
            name: "ck_movements_transfer_accounts",
            expression: `"destination_account_id" IS NULL OR "destination_account_id" <> "account_id"`,
        },
        {
            name: "ck_movements_installment_number",
            expression: `"installment_number" IS NULL OR ("installment_number" >= 1 AND "installment_purchase_id" IS NOT NULL)`,
        },
        {
            name: "ck_movements_prestamo_efectivo",
            expression: `NOT "es_prestamo_efectivo" OR ("type" = 'EXPENSE' AND "category" IS NULL AND "installment_purchase_id" IS NULL)`,
        },
        {
            name: "ck_movements_cobro_deuda_personal",
            expression: `"cobro_deuda_personal_id" IS NULL OR ("type" = 'INCOME' AND NOT "es_prestamo_efectivo")`,
        },
        { name: "ck_movements_transfer_category", expression: `"type" <> 'TRANSFER' OR "category" IS NULL` },
        {
            name: "ck_movements_recurring_link",
            expression: `("recurring_payment_id" IS NULL) = ("occurrence_date" IS NULL)`,
        },
        { name: "ck_movements_posted_date", expression: `"posted_date" IS NULL OR "type" <> 'TRANSFER'` },
        {
            name: "ck_movements_recurring_expense",
            expression: `"recurring_payment_id" IS NULL OR "type" = 'EXPENSE'`,
        },
        {
            name: "ck_movements_categoria_propia",
            expression: `"categoria_propia_id" IS NULL OR ("category" IS NOT NULL AND "category" = 'OTHER')`,
        },
    ],
});
