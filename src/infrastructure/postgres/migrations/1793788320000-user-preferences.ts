import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen (un tipo nuevo exige otra migración).
const PREVIOUS_DOMAIN_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged', 'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted', 'personal_debt.created', 'personal_debt.collected', 'personal_debt.settled', 'personal_debt.cancelled', 'personal_debt.installments_synced', 'household_debt.created', 'household_debt.collected', 'household_debt.settled', 'household_debt.cancelled', 'household_debt.disputed', 'household_debt.dispute_withdrawn', 'household_debt.dispute_resolved', 'recurring_payment.created', 'recurring_payment.updated', 'recurring_payment.deleted'`;
const PREFERENCES_TYPES = `'user_preferences.updated'`;
const PREVIOUS_AGGREGATES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user', 'loan', 'investment', 'shopping_list', 'contact', 'personal_debt', 'household_debt', 'recurring_payment'`;
const PREVIOUS_SECURITY_ACTIONS = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed'`;
const REFRESH_ACTIONS = `'auth.refresh_reuse_detected', 'auth.refresh_throttled'`;
const SECURITY_ACTIONS = `${PREVIOUS_SECURITY_ACTIONS}, ${REFRESH_ACTIONS}`;
const SECURITY_ENTITIES = `'auth', 'access', 'security'`;

async function replaceEventChecks(queryRunner: QueryRunner, types: string, aggregates: string): Promise<void> {
    await queryRunner.query(
        `ALTER TABLE "eventos_dominio" DROP CONSTRAINT "ck_eventos_dominio_tipo", DROP CONSTRAINT "ck_eventos_dominio_agregado"`,
    );
    await queryRunner.query(
        `ALTER TABLE "eventos_dominio"
            ADD CONSTRAINT "ck_eventos_dominio_tipo" CHECK ("tipo" IN (${types})),
            ADD CONSTRAINT "ck_eventos_dominio_agregado" CHECK ("agregado" IN (${aggregates}) AND split_part("tipo", '.', 1) = "agregado")`,
    );
}

// ck_audit_logs_accion_resultado y ck_audit_logs_forma solo usan la lista de seguridad, que no cambia aquí.
async function replaceAuditChecks(queryRunner: QueryRunner, actions: string, entities: string): Promise<void> {
    await queryRunner.query(
        `ALTER TABLE "audit_logs" DROP CONSTRAINT "ck_audit_logs_accion", DROP CONSTRAINT "ck_audit_logs_entidad"`,
    );
    await queryRunner.query(
        `ALTER TABLE "audit_logs"
            ADD CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${actions}, ${SECURITY_ACTIONS})),
            ADD CONSTRAINT "ck_audit_logs_entidad" CHECK ("entidad" IN (${entities}, ${SECURITY_ENTITIES}) AND split_part("accion", '.', 1) = "entidad")`,
    );
}

export class UserPreferences1793788320000 implements MigrationInterface {
    readonly name = "UserPreferences1793788320000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "preferencias_usuario" (
                "user_id" uuid NOT NULL,
                "preferences" jsonb NOT NULL,
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_preferencias_usuario" PRIMARY KEY ("user_id"),
                CONSTRAINT "fk_preferencias_usuario_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
                CONSTRAINT "ck_preferencias_usuario_objeto" CHECK (jsonb_typeof("preferences") = 'object'),
                CONSTRAINT "ck_preferencias_usuario_tamano" CHECK (octet_length("preferences"::text) <= 2048)
            )`,
        );

        await replaceEventChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${PREFERENCES_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'user_preferences'`,
        );
        await replaceAuditChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${PREFERENCES_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'user_preferences'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Los eventos se borran antes de restaurar los CHECK (no los admitirían); es una reversión de esquema de
        // desarrollo y los triggers de inmutabilidad se rehabilitan en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "agregado" = 'user_preferences'`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "entidad" = 'user_preferences'`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);

        await replaceAuditChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);

        await queryRunner.query(`DROP TABLE "preferencias_usuario"`);
    }
}
