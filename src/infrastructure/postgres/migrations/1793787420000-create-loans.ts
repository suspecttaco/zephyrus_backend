import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen (un tipo nuevo exige otra migración).
const PREVIOUS_DOMAIN_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed'`;
const LOAN_TYPES = `'loan.registered', 'loan.payment_registered', 'loan.liquidated'`;
const PREVIOUS_AGGREGATES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user'`;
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

export class CreateLoans1793787420000 implements MigrationInterface {
    readonly name = "CreateLoans1793787420000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "prestamos" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "grupo_id" uuid NOT NULL,
                "prestamista_id" uuid NOT NULL,
                "prestatario_id" uuid NOT NULL,
                "creado_por" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "saldo_centavos" bigint NOT NULL,
                "descripcion" text NOT NULL,
                "estado" text NOT NULL,
                "fecha" TIMESTAMP WITH TIME ZONE NOT NULL,
                "liquidado_en" TIMESTAMP WITH TIME ZONE,
                "liquidado_por" uuid,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_prestamos" PRIMARY KEY ("id"),
                CONSTRAINT "fk_prestamos_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_prestamos_prestamista" FOREIGN KEY ("prestamista_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_prestamos_prestatario" FOREIGN KEY ("prestatario_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_prestamos_creador" FOREIGN KEY ("creado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_prestamos_liquidador" FOREIGN KEY ("liquidado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_prestamos_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_prestamos_partes" CHECK ("prestamista_id" <> "prestatario_id"),
                CONSTRAINT "ck_prestamos_saldo" CHECK ("saldo_centavos" >= 0 AND "saldo_centavos" <= "monto_centavos"),
                CONSTRAINT "ck_prestamos_estado" CHECK ("estado" IN ('ACTIVE', 'PAID')),
                CONSTRAINT "ck_prestamos_liquidacion" CHECK (("estado" = 'ACTIVE' AND "saldo_centavos" > 0 AND "liquidado_en" IS NULL AND "liquidado_por" IS NULL) OR ("estado" = 'PAID' AND "saldo_centavos" = 0 AND "liquidado_en" IS NOT NULL AND "liquidado_por" IS NOT NULL)),
                CONSTRAINT "ck_prestamos_descripcion" CHECK (char_length(btrim("descripcion")) BETWEEN 1 AND 1000)
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_prestamos_grupo" ON "prestamos" ("grupo_id", "seq")`);
        await queryRunner.query(`CREATE INDEX "ix_prestamos_grupo_estado" ON "prestamos" ("grupo_id", "estado")`);
        await queryRunner.query(`CREATE INDEX "ix_prestamos_prestamista_id" ON "prestamos" ("prestamista_id")`);
        await queryRunner.query(`CREATE INDEX "ix_prestamos_prestatario_id" ON "prestamos" ("prestatario_id")`);
        await queryRunner.query(`CREATE INDEX "ix_prestamos_creado_por" ON "prestamos" ("creado_por")`);
        await queryRunner.query(`CREATE INDEX "ix_prestamos_liquidado_por" ON "prestamos" ("liquidado_por")`);

        await queryRunner.query(
            `CREATE TABLE "abonos_prestamo" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "prestamo_id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "pagado_por" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "saldo_posterior_centavos" bigint NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_abonos_prestamo" PRIMARY KEY ("id"),
                CONSTRAINT "fk_abonos_prestamo_prestamo" FOREIGN KEY ("prestamo_id") REFERENCES "prestamos"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_abonos_prestamo_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_abonos_prestamo_pagador" FOREIGN KEY ("pagado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_abonos_prestamo_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_abonos_prestamo_saldo" CHECK ("saldo_posterior_centavos" >= 0)
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_abonos_prestamo_prestamo" ON "abonos_prestamo" ("prestamo_id", "seq")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_abonos_prestamo_grupo_id" ON "abonos_prestamo" ("grupo_id")`);
        await queryRunner.query(`CREATE INDEX "ix_abonos_prestamo_pagado_por" ON "abonos_prestamo" ("pagado_por")`);

        await replaceEventChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${LOAN_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'loan'`,
        );
        await replaceAuditChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${LOAN_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'loan'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Los eventos de préstamos se borran antes de restaurar los CHECK (no los admitirían); es una reversión de
        // esquema de desarrollo y los triggers de inmutabilidad se rehabilitan en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "agregado" = 'loan'`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "entidad" = 'loan'`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);

        await replaceAuditChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);

        await queryRunner.query(`DROP TABLE "abonos_prestamo"`);
        await queryRunner.query(`DROP TABLE "prestamos"`);
    }
}
