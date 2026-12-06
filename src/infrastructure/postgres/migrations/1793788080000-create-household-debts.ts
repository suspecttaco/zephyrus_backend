import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen (un tipo nuevo exige otra migración).
const PREVIOUS_BASE_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged'`;
const CONTACT_TYPES = `'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted'`;
const PERSONAL_DEBT_TYPES = `'personal_debt.created', 'personal_debt.collected', 'personal_debt.settled', 'personal_debt.cancelled', 'personal_debt.installments_synced'`;
const PREVIOUS_DOMAIN_TYPES = `${PREVIOUS_BASE_TYPES}, ${CONTACT_TYPES}, ${PERSONAL_DEBT_TYPES}`;
const HOUSEHOLD_DEBT_TYPES = `'household_debt.created', 'household_debt.collected', 'household_debt.settled', 'household_debt.cancelled', 'household_debt.disputed', 'household_debt.dispute_withdrawn', 'household_debt.dispute_resolved'`;
const PREVIOUS_AGGREGATES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user', 'loan', 'investment', 'shopping_list', 'contact', 'personal_debt'`;
const SECURITY_ACTIONS = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed'`;
const SECURITY_ENTITIES = `'auth', 'access', 'security'`;

const SETTLEMENT_NOTIFICATION_TYPES = `'SETTLEMENT_CREATED', 'SETTLEMENT_NOTIFIED', 'SETTLEMENT_PAYMENT_DECLARED', 'SETTLEMENT_PAYMENT_REJECTED', 'SETTLEMENT_VERIFIED', 'SETTLEMENT_CANCELLED'`;
const DEBT_NOTIFICATION_TYPES = `'HOUSEHOLD_DEBT_CREATED', 'HOUSEHOLD_DEBT_COLLECTED', 'HOUSEHOLD_DEBT_DISPUTED', 'HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN', 'HOUSEHOLD_DEBT_DISPUTE_RESOLVED', 'HOUSEHOLD_DEBT_CANCELLED', 'HOUSEHOLD_DEBT_SETTLED'`;

const PREVIOUS_NOTIFICATION_ORIGIN = `("tipo" = 'CARD_CUTOFF_REMINDER' AND "cuenta_id" IS NOT NULL AND "fecha_corte" IS NOT NULL AND "liquidacion_id" IS NULL AND "grupo_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL) OR ("tipo" <> 'CARD_CUTOFF_REMINDER' AND "cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "liquidacion_id" IS NOT NULL AND "grupo_id" IS NOT NULL AND "historial_id" IS NOT NULL AND "actor_id" IS NOT NULL)`;
const NOTIFICATION_ORIGIN = `("tipo" = 'CARD_CUTOFF_REMINDER' AND "cuenta_id" IS NOT NULL AND "fecha_corte" IS NOT NULL AND "liquidacion_id" IS NULL AND "grupo_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL AND "deuda_hogar_id" IS NULL AND "clave_origen" IS NULL) OR ("tipo" IN (${DEBT_NOTIFICATION_TYPES}) AND "deuda_hogar_id" IS NOT NULL AND "clave_origen" IS NOT NULL AND "grupo_id" IS NOT NULL AND "actor_id" IS NOT NULL AND "cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "liquidacion_id" IS NULL AND "historial_id" IS NULL) OR ("tipo" <> 'CARD_CUTOFF_REMINDER' AND "tipo" NOT IN (${DEBT_NOTIFICATION_TYPES}) AND "cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "deuda_hogar_id" IS NULL AND "clave_origen" IS NULL AND "liquidacion_id" IS NOT NULL AND "grupo_id" IS NOT NULL AND "historial_id" IS NOT NULL AND "actor_id" IS NOT NULL)`;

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

async function replaceNotificationChecks(queryRunner: QueryRunner, types: string, origin: string): Promise<void> {
    await queryRunner.query(
        `ALTER TABLE "notificaciones" DROP CONSTRAINT "ck_notificaciones_origen", DROP CONSTRAINT "ck_notificaciones_tipo"`,
    );
    await queryRunner.query(
        `ALTER TABLE "notificaciones"
            ADD CONSTRAINT "ck_notificaciones_tipo" CHECK ("tipo" IN (${types})),
            ADD CONSTRAINT "ck_notificaciones_origen" CHECK (${origin})`,
    );
}

export class CreateHouseholdDebts1793788080000 implements MigrationInterface {
    readonly name = "CreateHouseholdDebts1793788080000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "deudas_hogar" (
                "id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "gasto_id" uuid NOT NULL,
                "acreedor_id" uuid NOT NULL,
                "deudor_id" uuid NOT NULL,
                "creado_por" uuid NOT NULL,
                "concepto" text NOT NULL,
                "notas" text,
                "monto_centavos" bigint NOT NULL,
                "cobrado_centavos" bigint NOT NULL,
                "estado" text NOT NULL,
                "disputa_motivo" text,
                "disputada_en" TIMESTAMP WITH TIME ZONE,
                "disputa_resolucion" text,
                "clave_idempotencia" text,
                "huella" text,
                "liquidada_en" TIMESTAMP WITH TIME ZONE,
                "cancelada_en" TIMESTAMP WITH TIME ZONE,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_deudas_hogar" PRIMARY KEY ("id"),
                CONSTRAINT "fk_deudas_hogar_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_deudas_hogar_gasto" FOREIGN KEY ("gasto_id") REFERENCES "gastos"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_deudas_hogar_acreedor" FOREIGN KEY ("acreedor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_deudas_hogar_deudor" FOREIGN KEY ("deudor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_deudas_hogar_creador" FOREIGN KEY ("creado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_deudas_hogar_estado" CHECK ("estado" IN ('ACTIVE', 'DISPUTED', 'SETTLED', 'CANCELLED')),
                CONSTRAINT "ck_deudas_hogar_resolucion" CHECK ("disputa_resolucion" IS NULL OR "disputa_resolucion" IN ('OPEN', 'WITHDRAWN', 'KEPT')),
                CONSTRAINT "ck_deudas_hogar_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_deudas_hogar_cobrado" CHECK ("cobrado_centavos" >= 0 AND "cobrado_centavos" <= "monto_centavos"),
                CONSTRAINT "ck_deudas_hogar_partes" CHECK ("acreedor_id" <> "deudor_id"),
                CONSTRAINT "ck_deudas_hogar_liquidada" CHECK (("estado" = 'SETTLED') = ("liquidada_en" IS NOT NULL) AND ("estado" = 'SETTLED') = ("cobrado_centavos" = "monto_centavos")),
                CONSTRAINT "ck_deudas_hogar_cancelada" CHECK (("estado" = 'CANCELLED') = ("cancelada_en" IS NOT NULL)),
                CONSTRAINT "ck_deudas_hogar_disputa" CHECK (("estado" = 'DISPUTED') = COALESCE("disputa_resolucion" = 'OPEN', false) AND ("disputa_resolucion" IS NULL) = ("disputa_motivo" IS NULL) AND ("disputa_resolucion" IS NULL) = ("disputada_en" IS NULL) AND ("estado" <> 'CANCELLED' OR "disputa_resolucion" IS NULL)),
                CONSTRAINT "ck_deudas_hogar_concepto" CHECK (char_length(btrim("concepto")) BETWEEN 1 AND 200),
                CONSTRAINT "ck_deudas_hogar_notas" CHECK ("notas" IS NULL OR char_length("notas") BETWEEN 1 AND 500),
                CONSTRAINT "ck_deudas_hogar_motivo" CHECK ("disputa_motivo" IS NULL OR char_length(btrim("disputa_motivo")) BETWEEN 1 AND 500)
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_deudas_hogar_grupo_estado" ON "deudas_hogar" ("grupo_id", "estado")`);
        await queryRunner.query(`CREATE INDEX "ix_deudas_hogar_deudor" ON "deudas_hogar" ("deudor_id")`);
        await queryRunner.query(`CREATE INDEX "ix_deudas_hogar_acreedor" ON "deudas_hogar" ("acreedor_id")`);
        await queryRunner.query(`CREATE INDEX "ix_deudas_hogar_gasto" ON "deudas_hogar" ("gasto_id")`);
        await queryRunner.query(`CREATE INDEX "ix_deudas_hogar_creador" ON "deudas_hogar" ("creado_por")`);
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_deudas_hogar_gasto_deudor" ON "deudas_hogar" ("gasto_id", "deudor_id") WHERE "estado" <> 'CANCELLED'`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_deudas_hogar_clave" ON "deudas_hogar" ("creado_por", "clave_idempotencia") WHERE "clave_idempotencia" IS NOT NULL`,
        );

        await queryRunner.query(
            `CREATE TABLE "cobros_deuda_hogar" (
                "id" uuid NOT NULL,
                "deuda_id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "restante_despues_centavos" bigint NOT NULL,
                "cobrado_por" uuid NOT NULL,
                "clave_idempotencia" text,
                "huella" text,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_cobros_deuda_hogar" PRIMARY KEY ("id"),
                CONSTRAINT "fk_cobros_deuda_hogar_deuda" FOREIGN KEY ("deuda_id") REFERENCES "deudas_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_cobros_deuda_hogar_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_cobros_deuda_hogar_cobrador" FOREIGN KEY ("cobrado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_cobros_deuda_hogar_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_cobros_deuda_hogar_restante" CHECK ("restante_despues_centavos" >= 0)
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_cobros_deuda_hogar_deuda" ON "cobros_deuda_hogar" ("deuda_id", "creado_en", "id")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_cobros_deuda_hogar_grupo" ON "cobros_deuda_hogar" ("grupo_id")`);
        await queryRunner.query(
            `CREATE INDEX "ix_cobros_deuda_hogar_cobrador" ON "cobros_deuda_hogar" ("cobrado_por")`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_cobros_deuda_hogar_clave" ON "cobros_deuda_hogar" ("deuda_id", "cobrado_por", "clave_idempotencia") WHERE "clave_idempotencia" IS NOT NULL`,
        );

        await queryRunner.query(`ALTER TABLE "notificaciones" ADD COLUMN "deuda_hogar_id" uuid`);
        await queryRunner.query(`ALTER TABLE "notificaciones" ADD COLUMN "clave_origen" text`);
        await queryRunner.query(
            `ALTER TABLE "notificaciones" ADD CONSTRAINT "fk_notificaciones_deuda_hogar" FOREIGN KEY ("deuda_hogar_id") REFERENCES "deudas_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await replaceNotificationChecks(
            queryRunner,
            `${SETTLEMENT_NOTIFICATION_TYPES}, 'CARD_CUTOFF_REMINDER', ${DEBT_NOTIFICATION_TYPES}`,
            NOTIFICATION_ORIGIN,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_notificaciones_deuda_hogar_origen" ON "notificaciones" ("deuda_hogar_id", "clave_origen", "usuario_id") WHERE "deuda_hogar_id" IS NOT NULL`,
        );

        await replaceEventChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${HOUSEHOLD_DEBT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'household_debt'`,
        );
        await replaceAuditChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${HOUSEHOLD_DEBT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'household_debt'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Los eventos se borran antes de restaurar los CHECK (no los admitirían); es una reversión de esquema de
        // desarrollo y los triggers de inmutabilidad se rehabilitan en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "agregado" = 'household_debt'`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "entidad" = 'household_debt'`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);

        await replaceAuditChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);

        await queryRunner.query(`DROP INDEX "uq_notificaciones_deuda_hogar_origen"`);
        await queryRunner.query(`DELETE FROM "notificaciones" WHERE "deuda_hogar_id" IS NOT NULL`);
        await replaceNotificationChecks(
            queryRunner,
            `${SETTLEMENT_NOTIFICATION_TYPES}, 'CARD_CUTOFF_REMINDER'`,
            PREVIOUS_NOTIFICATION_ORIGIN,
        );
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP CONSTRAINT "fk_notificaciones_deuda_hogar"`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP COLUMN "clave_origen"`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP COLUMN "deuda_hogar_id"`);
        await queryRunner.query(`DROP TABLE "cobros_deuda_hogar"`);
        await queryRunner.query(`DROP TABLE "deudas_hogar"`);
    }
}
