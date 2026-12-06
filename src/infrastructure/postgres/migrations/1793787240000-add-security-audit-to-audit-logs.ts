import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen.
const DOMAIN_ACTIONS = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed'`;
const SECURITY_ACTIONS = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed'`;
const DOMAIN_ENTITIES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user'`;
const SECURITY_ENTITIES = `'auth', 'access', 'security'`;

export class AddSecurityAuditToAuditLogs1793787240000 implements MigrationInterface {
    readonly name = "AddSecurityAuditToAuditLogs1793787240000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "audit_logs"
                ADD COLUMN "resultado" text NOT NULL DEFAULT 'success',
                ADD COLUMN "motivo" text,
                ADD COLUMN "recurso" text,
                ADD COLUMN "sujeto" text,
                ALTER COLUMN "evento_id" DROP NOT NULL,
                ALTER COLUMN "entidad_id" DROP NOT NULL,
                ALTER COLUMN "actor_id" DROP NOT NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "audit_logs" DROP CONSTRAINT "ck_audit_logs_accion", DROP CONSTRAINT "ck_audit_logs_entidad"`,
        );
        await queryRunner.query(
            `ALTER TABLE "audit_logs"
                ADD CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${DOMAIN_ACTIONS}, ${SECURITY_ACTIONS})),
                ADD CONSTRAINT "ck_audit_logs_entidad" CHECK ("entidad" IN (${DOMAIN_ENTITIES}, ${SECURITY_ENTITIES}) AND split_part("accion", '.', 1) = "entidad"),
                ADD CONSTRAINT "ck_audit_logs_resultado" CHECK ("resultado" IN ('success', 'failure', 'denied', 'throttled', 'suppressed')),
                ADD CONSTRAINT "ck_audit_logs_accion_resultado" CHECK (
                    ("accion" IN ('auth.login_succeeded', 'auth.register_succeeded') AND "resultado" = 'success')
                    OR ("accion" IN ('auth.login_failed', 'auth.register_failed') AND "resultado" = 'failure')
                    OR ("accion" IN ('access.denied') AND "resultado" = 'denied')
                    OR ("accion" IN ('auth.login_throttled') AND "resultado" = 'throttled')
                    OR ("accion" IN ('security.audit_suppressed') AND "resultado" = 'suppressed')
                    OR ("accion" NOT IN (${SECURITY_ACTIONS}) AND "resultado" = 'success')),
                ADD CONSTRAINT "ck_audit_logs_forma" CHECK (
                    ("accion" NOT IN (${SECURITY_ACTIONS})
                        AND "evento_id" IS NOT NULL AND "entidad_id" IS NOT NULL AND "actor_id" IS NOT NULL
                        AND "motivo" IS NULL AND "recurso" IS NULL AND "sujeto" IS NULL)
                    OR ("accion" IN (${SECURITY_ACTIONS})
                        AND "evento_id" IS NULL AND "grupo_id" IS NULL AND "antes" IS NULL AND "despues" IS NULL)),
                ADD CONSTRAINT "ck_audit_logs_texto" CHECK (
                    char_length("motivo") <= 40 AND char_length("recurso") <= 200
                    AND ("sujeto" IS NULL OR "sujeto" ~ '^[0-9a-f]{16}$')
                    AND ("recurso" IS NULL OR "accion" = 'security.audit_suppressed' OR "recurso" ~ '^[A-Z]{3,7} /[A-Za-z0-9_:./-]{0,190}$'))`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_audit_logs_resultado" ON "audit_logs" ("resultado", "seq") WHERE "resultado" <> 'success'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Única operación que borra filas de la bitácora: es una reversión de esquema de desarrollo, igual que el
        // down de la migración que la creó, y el trigger se rehabilita antes de terminar.
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "accion" IN (${SECURITY_ACTIONS})`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DROP INDEX "ix_audit_logs_resultado"`);
        await queryRunner.query(
            `ALTER TABLE "audit_logs"
                DROP CONSTRAINT "ck_audit_logs_texto",
                DROP CONSTRAINT "ck_audit_logs_forma",
                DROP CONSTRAINT "ck_audit_logs_accion_resultado",
                DROP CONSTRAINT "ck_audit_logs_resultado",
                DROP CONSTRAINT "ck_audit_logs_entidad",
                DROP CONSTRAINT "ck_audit_logs_accion"`,
        );
        await queryRunner.query(
            `ALTER TABLE "audit_logs"
                DROP COLUMN "sujeto",
                DROP COLUMN "recurso",
                DROP COLUMN "motivo",
                DROP COLUMN "resultado",
                ALTER COLUMN "evento_id" SET NOT NULL,
                ALTER COLUMN "entidad_id" SET NOT NULL,
                ALTER COLUMN "actor_id" SET NOT NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "audit_logs"
                ADD CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${DOMAIN_ACTIONS})),
                ADD CONSTRAINT "ck_audit_logs_entidad" CHECK ("entidad" IN (${DOMAIN_ENTITIES}) AND split_part("accion", '.', 1) = "entidad")`,
        );
    }
}
