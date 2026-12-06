import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen (un tipo nuevo exige otra migración).
const PREVIOUS_DOMAIN_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated'`;
const INVESTMENT_TYPES = `'investment.created', 'investment.contribution_registered', 'investment.return_registered'`;
const PREVIOUS_AGGREGATES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user', 'loan'`;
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

export class CreateInvestments1793787480000 implements MigrationInterface {
    readonly name = "CreateInvestments1793787480000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "inversiones" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "grupo_id" uuid NOT NULL,
                "creado_por" uuid NOT NULL,
                "nombre" text NOT NULL,
                "rendimiento_esperado" numeric(7,2),
                "estado" text NOT NULL,
                "invertido_centavos" bigint NOT NULL,
                "rendimiento_total_centavos" bigint NOT NULL,
                "fecha" TIMESTAMP WITH TIME ZONE NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_inversiones" PRIMARY KEY ("id"),
                CONSTRAINT "fk_inversiones_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_inversiones_creador" FOREIGN KEY ("creado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_inversiones_nombre" CHECK (char_length(btrim("nombre")) BETWEEN 1 AND 120),
                CONSTRAINT "ck_inversiones_rendimiento_esperado" CHECK ("rendimiento_esperado" IS NULL OR "rendimiento_esperado" BETWEEN 0 AND 1000),
                CONSTRAINT "ck_inversiones_estado" CHECK ("estado" IN ('ACTIVE', 'LIQUIDATED')),
                CONSTRAINT "ck_inversiones_invertido" CHECK ("invertido_centavos" >= 0)
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_inversiones_grupo" ON "inversiones" ("grupo_id", "seq")`);
        await queryRunner.query(`CREATE INDEX "ix_inversiones_grupo_estado" ON "inversiones" ("grupo_id", "estado")`);
        await queryRunner.query(`CREATE INDEX "ix_inversiones_creado_por" ON "inversiones" ("creado_por")`);

        // Sin columna de cuenta ni de movimiento: el grupo no debe poder inferir cuentas personales del aportante.
        await queryRunner.query(
            `CREATE TABLE "aportes_inversion" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "inversion_id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "usuario_id" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_aportes_inversion" PRIMARY KEY ("id"),
                CONSTRAINT "fk_aportes_inversion_inversion" FOREIGN KEY ("inversion_id") REFERENCES "inversiones"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_aportes_inversion_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_aportes_inversion_usuario" FOREIGN KEY ("usuario_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_aportes_inversion_monto" CHECK ("monto_centavos" > 0)
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_aportes_inversion_inversion" ON "aportes_inversion" ("inversion_id", "seq")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_aportes_inversion_grupo_id" ON "aportes_inversion" ("grupo_id")`);
        await queryRunner.query(`CREATE INDEX "ix_aportes_inversion_usuario_id" ON "aportes_inversion" ("usuario_id")`);

        await queryRunner.query(
            `CREATE TABLE "rendimientos_inversion" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "inversion_id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "registrado_por" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "descripcion" text,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_rendimientos_inversion" PRIMARY KEY ("id"),
                CONSTRAINT "fk_rendimientos_inversion_inversion" FOREIGN KEY ("inversion_id") REFERENCES "inversiones"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_rendimientos_inversion_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_rendimientos_inversion_registrador" FOREIGN KEY ("registrado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_rendimientos_inversion_monto" CHECK ("monto_centavos" <> 0),
                CONSTRAINT "ck_rendimientos_inversion_descripcion" CHECK ("descripcion" IS NULL OR char_length(btrim("descripcion")) BETWEEN 1 AND 500)
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_rendimientos_inversion_inversion" ON "rendimientos_inversion" ("inversion_id", "seq")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_rendimientos_inversion_grupo_id" ON "rendimientos_inversion" ("grupo_id")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_rendimientos_inversion_registrado_por" ON "rendimientos_inversion" ("registrado_por")`,
        );

        await replaceEventChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${INVESTMENT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'investment'`,
        );
        await replaceAuditChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${INVESTMENT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'investment'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Los eventos de inversiones se borran antes de restaurar los CHECK (no los admitirían); es una reversión de
        // esquema de desarrollo y los triggers de inmutabilidad se rehabilitan en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "agregado" = 'investment'`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "entidad" = 'investment'`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);

        await replaceAuditChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);

        await queryRunner.query(`DROP TABLE "rendimientos_inversion"`);
        await queryRunner.query(`DROP TABLE "aportes_inversion"`);
        await queryRunner.query(`DROP TABLE "inversiones"`);
    }
}
