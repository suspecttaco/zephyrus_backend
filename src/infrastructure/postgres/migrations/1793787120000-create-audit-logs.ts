import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si el catálogo del código crece (un tipo nuevo exige otra migración).
const ACTIONS = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed'`;
const ENTITIES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user'`;

export class CreateAuditLogs1793787120000 implements MigrationInterface {
    readonly name = "CreateAuditLogs1793787120000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "audit_logs" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "evento_id" uuid NOT NULL,
                "accion" text NOT NULL,
                "entidad" text NOT NULL,
                "entidad_id" uuid NOT NULL,
                "grupo_id" uuid,
                "actor_id" uuid NOT NULL,
                "ip" text,
                "ocurrido_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "antes" jsonb,
                "despues" jsonb,
                CONSTRAINT "pk_audit_logs" PRIMARY KEY ("id"),
                CONSTRAINT "uq_audit_logs_seq" UNIQUE ("seq"),
                CONSTRAINT "uq_audit_logs_evento" UNIQUE ("evento_id"),
                CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${ACTIONS})),
                CONSTRAINT "ck_audit_logs_entidad" CHECK ("entidad" IN (${ENTITIES}) AND split_part("accion", '.', 1) = "entidad"),
                CONSTRAINT "ck_audit_logs_antes" CHECK ("antes" IS NULL OR jsonb_typeof("antes") = 'object'),
                CONSTRAINT "ck_audit_logs_despues" CHECK ("despues" IS NULL OR jsonb_typeof("despues") = 'object')
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_audit_logs_actor" ON "audit_logs" ("actor_id", "seq")`);
        await queryRunner.query(
            `CREATE INDEX "ix_audit_logs_entidad" ON "audit_logs" ("entidad", "entidad_id", "seq")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_audit_logs_accion" ON "audit_logs" ("accion", "seq")`);
        await queryRunner.query(`CREATE INDEX "ix_audit_logs_ocurrido_en" ON "audit_logs" ("ocurrido_en")`);
        // OR REPLACE: dropSchema de TypeORM (usado por las pruebas) borra las tablas pero no las funciones.
        await queryRunner.query(
            `CREATE OR REPLACE FUNCTION "audit_logs_inmutable"() RETURNS trigger AS $$
            BEGIN
                RAISE EXCEPTION 'audit_logs es append-only' USING ERRCODE = 'restrict_violation';
            END;
            $$ LANGUAGE plpgsql`,
        );
        // Por fila: TRUNCATE (limpieza de pruebas) no lo dispara.
        await queryRunner.query(
            `CREATE TRIGGER "tr_audit_logs_inmutable" BEFORE UPDATE OR DELETE ON "audit_logs"
            FOR EACH ROW EXECUTE FUNCTION "audit_logs_inmutable"()`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TRIGGER "tr_audit_logs_inmutable" ON "audit_logs"`);
        await queryRunner.query(`DROP FUNCTION "audit_logs_inmutable"()`);
        await queryRunner.query(`DROP TABLE "audit_logs"`);
    }
}
