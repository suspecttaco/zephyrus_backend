import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen (un tipo nuevo exige otra migración).
const PREVIOUS_BASE_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged'`;
const CONTACT_TYPES = `'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted'`;
const PREVIOUS_DOMAIN_TYPES = `${PREVIOUS_BASE_TYPES}, ${CONTACT_TYPES}`;
const DEBT_TYPES = `'personal_debt.created', 'personal_debt.collected', 'personal_debt.settled', 'personal_debt.cancelled', 'personal_debt.installments_synced'`;
const PREVIOUS_AGGREGATES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user', 'loan', 'investment', 'shopping_list', 'contact'`;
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

export class CreatePersonalDebts1793787960000 implements MigrationInterface {
    readonly name = "CreatePersonalDebts1793787960000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "deudas_personales" (
                "id" uuid NOT NULL,
                "acreedor_id" uuid NOT NULL,
                "contacto_id" uuid NOT NULL,
                "concepto" text NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "cobrado_centavos" bigint NOT NULL,
                "estado" text NOT NULL,
                "origen" text NOT NULL,
                "movimiento_id" uuid,
                "compra_plazos_id" uuid,
                "cuenta_acreedor_id" uuid NOT NULL,
                "fecha" TIMESTAMP WITH TIME ZONE NOT NULL,
                "cuotas_total" integer,
                "cuotas_cargadas" integer,
                "cuotas_adelantadas" integer,
                "cancelacion_motivo" text,
                "cobrado_antes_cancelar_centavos" bigint,
                "clave_idempotencia" text,
                "huella" text,
                "liquidada_en" TIMESTAMP WITH TIME ZONE,
                "cancelada_en" TIMESTAMP WITH TIME ZONE,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_deudas_personales" PRIMARY KEY ("id"),
                CONSTRAINT "fk_deudas_personales_acreedor" FOREIGN KEY ("acreedor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_deudas_personales_contacto" FOREIGN KEY ("contacto_id") REFERENCES "contactos"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_deudas_personales_movimiento" FOREIGN KEY ("movimiento_id") REFERENCES "movements"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_deudas_personales_compra" FOREIGN KEY ("compra_plazos_id") REFERENCES "installment_purchases"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_deudas_personales_cuenta" FOREIGN KEY ("cuenta_acreedor_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_deudas_personales_estado" CHECK ("estado" IN ('ACTIVE', 'SETTLED', 'CANCELLED')),
                CONSTRAINT "ck_deudas_personales_origen" CHECK ("origen" IN ('MOVEMENT', 'INSTALLMENT_PURCHASE', 'CASH_LOAN')),
                CONSTRAINT "ck_deudas_personales_motivo" CHECK ("cancelacion_motivo" IS NULL OR "cancelacion_motivo" IN ('CREDITOR', 'PURCHASE_CANCELLED')),
                CONSTRAINT "ck_deudas_personales_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_deudas_personales_cobrado" CHECK ("cobrado_centavos" >= 0 AND "cobrado_centavos" <= "monto_centavos"),
                CONSTRAINT "ck_deudas_personales_liquidada" CHECK (("estado" = 'SETTLED') = ("liquidada_en" IS NOT NULL) AND ("estado" <> 'SETTLED' OR "cobrado_centavos" = "monto_centavos")),
                CONSTRAINT "ck_deudas_personales_cancelada" CHECK (("estado" = 'CANCELLED') = ("cancelada_en" IS NOT NULL)),
                CONSTRAINT "ck_deudas_personales_origen_exclusivo" CHECK (CASE WHEN "origen" = 'INSTALLMENT_PURCHASE' THEN "compra_plazos_id" IS NOT NULL AND "movimiento_id" IS NULL ELSE "movimiento_id" IS NOT NULL AND "compra_plazos_id" IS NULL END),
                CONSTRAINT "ck_deudas_personales_cuotas" CHECK (CASE WHEN "origen" = 'INSTALLMENT_PURCHASE' THEN "cuotas_total" BETWEEN 1 AND 120 AND "cuotas_cargadas" >= 0 AND "cuotas_adelantadas" >= 0 AND "cuotas_cargadas" + "cuotas_adelantadas" <= "cuotas_total" ELSE "cuotas_total" IS NULL AND "cuotas_cargadas" IS NULL AND "cuotas_adelantadas" IS NULL END),
                CONSTRAINT "ck_deudas_personales_concepto" CHECK (char_length(btrim("concepto")) BETWEEN 1 AND 200)
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_deudas_personales_acreedor_estado" ON "deudas_personales" ("acreedor_id", "estado")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_deudas_personales_contacto" ON "deudas_personales" ("contacto_id")`);
        await queryRunner.query(
            `CREATE INDEX "ix_deudas_personales_movimiento" ON "deudas_personales" ("movimiento_id")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_deudas_personales_compra" ON "deudas_personales" ("compra_plazos_id")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_deudas_personales_cuenta" ON "deudas_personales" ("cuenta_acreedor_id")`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_deudas_personales_clave" ON "deudas_personales" ("acreedor_id", "clave_idempotencia") WHERE "clave_idempotencia" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_deudas_personales_compra_contacto" ON "deudas_personales" ("contacto_id", "compra_plazos_id") WHERE "estado" <> 'CANCELLED' AND "compra_plazos_id" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_deudas_personales_prestamo" ON "deudas_personales" ("movimiento_id") WHERE "origen" = 'CASH_LOAN'`,
        );

        await queryRunner.query(
            `CREATE TABLE "cobros_deuda_personal" (
                "id" uuid NOT NULL,
                "deuda_id" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "cuenta_destino_id" uuid NOT NULL,
                "nota" text,
                "clave_idempotencia" text,
                "huella" text,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_cobros_deuda_personal" PRIMARY KEY ("id"),
                CONSTRAINT "fk_cobros_deuda_personal_deuda" FOREIGN KEY ("deuda_id") REFERENCES "deudas_personales"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_cobros_deuda_personal_cuenta" FOREIGN KEY ("cuenta_destino_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_cobros_deuda_personal_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_cobros_deuda_personal_nota" CHECK ("nota" IS NULL OR char_length("nota") <= 500)
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_cobros_deuda_personal_deuda" ON "cobros_deuda_personal" ("deuda_id", "creado_en", "id")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_cobros_deuda_personal_cuenta" ON "cobros_deuda_personal" ("cuenta_destino_id")`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_cobros_deuda_personal_clave" ON "cobros_deuda_personal" ("deuda_id", "clave_idempotencia") WHERE "clave_idempotencia" IS NOT NULL`,
        );

        await queryRunner.query(
            `ALTER TABLE "movements" ADD COLUMN "es_prestamo_efectivo" boolean NOT NULL DEFAULT false`,
        );
        await queryRunner.query(`ALTER TABLE "movements" ADD COLUMN "cobro_deuda_personal_id" uuid`);
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "fk_movements_cobro_deuda_personal" FOREIGN KEY ("cobro_deuda_personal_id") REFERENCES "cobros_deuda_personal"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_movements_cobro_deuda_personal" ON "movements" ("cobro_deuda_personal_id") WHERE "cobro_deuda_personal_id" IS NOT NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "ck_movements_prestamo_efectivo" CHECK (NOT "es_prestamo_efectivo" OR ("type" = 'EXPENSE' AND "category" IS NULL AND "installment_purchase_id" IS NULL))`,
        );
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "ck_movements_cobro_deuda_personal" CHECK ("cobro_deuda_personal_id" IS NULL OR ("type" = 'INCOME' AND NOT "es_prestamo_efectivo"))`,
        );

        await replaceEventChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${DEBT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'personal_debt'`,
        );
        await replaceAuditChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${DEBT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'personal_debt'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Los eventos de deudas se borran antes de restaurar los CHECK (no los admitirían); es una reversión de
        // esquema de desarrollo y los triggers de inmutabilidad se rehabilitan en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "agregado" = 'personal_debt'`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "entidad" = 'personal_debt'`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);

        await replaceAuditChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);

        await queryRunner.query(`ALTER TABLE "movements" DROP CONSTRAINT "ck_movements_cobro_deuda_personal"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP CONSTRAINT "ck_movements_prestamo_efectivo"`);
        await queryRunner.query(`DROP INDEX "uq_movements_cobro_deuda_personal"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP CONSTRAINT "fk_movements_cobro_deuda_personal"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP COLUMN "cobro_deuda_personal_id"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP COLUMN "es_prestamo_efectivo"`);
        await queryRunner.query(`DROP TABLE "cobros_deuda_personal"`);
        await queryRunner.query(`DROP TABLE "deudas_personales"`);
    }
}
