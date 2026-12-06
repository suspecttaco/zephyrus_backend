import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen (un tipo nuevo exige otra migración).
const PREVIOUS_DOMAIN_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged'`;
const CONTACT_TYPES = `'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted'`;
const PREVIOUS_AGGREGATES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user', 'loan', 'investment', 'shopping_list'`;
const SECURITY_ACTIONS = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed'`;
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

export class CreateContacts1793787900000 implements MigrationInterface {
    readonly name = "CreateContacts1793787900000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "contactos" (
                "id" uuid NOT NULL,
                "usuario_id" uuid NOT NULL,
                "nombre" text NOT NULL,
                "nombre_normalizado" text NOT NULL,
                "correo" text,
                "archivado_en" TIMESTAMP WITH TIME ZONE,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_contactos" PRIMARY KEY ("id"),
                CONSTRAINT "fk_contactos_usuario" FOREIGN KEY ("usuario_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_contactos_nombre" CHECK (char_length(btrim("nombre")) BETWEEN 1 AND 100),
                CONSTRAINT "ck_contactos_nombre_normalizado" CHECK (char_length("nombre_normalizado") BETWEEN 1 AND 100),
                CONSTRAINT "ck_contactos_correo" CHECK ("correo" IS NULL OR ("correo" = lower(btrim("correo")) AND char_length("correo") BETWEEN 3 AND 254)),
                CONSTRAINT "ck_contactos_archivado" CHECK ("archivado_en" IS NULL OR "archivado_en" >= "creado_en")
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_contactos_usuario" ON "contactos" ("usuario_id")`);
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_contactos_usuario_correo" ON "contactos" ("usuario_id", "correo") WHERE "correo" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_contactos_usuario_nombre_activo" ON "contactos" ("usuario_id", "nombre_normalizado") WHERE "archivado_en" IS NULL`,
        );

        await replaceEventChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${CONTACT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'contact'`,
        );
        await replaceAuditChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${CONTACT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'contact'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Los eventos de contactos se borran antes de restaurar los CHECK (no los admitirían); es una reversión de
        // esquema de desarrollo y los triggers de inmutabilidad se rehabilitan en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "agregado" = 'contact'`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "entidad" = 'contact'`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);

        await replaceAuditChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);

        await queryRunner.query(`DROP TABLE "contactos"`);
    }
}
