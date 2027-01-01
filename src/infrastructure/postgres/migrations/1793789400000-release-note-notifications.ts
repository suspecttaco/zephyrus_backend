import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen.
const SETTLEMENT_TYPES = `'SETTLEMENT_CREATED', 'SETTLEMENT_NOTIFIED', 'SETTLEMENT_PAYMENT_DECLARED', 'SETTLEMENT_PAYMENT_REJECTED', 'SETTLEMENT_VERIFIED', 'SETTLEMENT_CANCELLED'`;
const DEBT_TYPES = `'HOUSEHOLD_DEBT_CREATED', 'HOUSEHOLD_DEBT_COLLECTED', 'HOUSEHOLD_DEBT_DISPUTED', 'HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN', 'HOUSEHOLD_DEBT_DISPUTE_RESOLVED', 'HOUSEHOLD_DEBT_CANCELLED', 'HOUSEHOLD_DEBT_SETTLED'`;
const REMINDER_TYPES = `'CARD_PAYMENT_REMINDER', 'INSTALLMENT_CHARGE_REMINDER', 'RECURRING_PAYMENT_REMINDER', 'DEBT_PAYMENT_REMINDER', 'DEBT_COLLECTION_REMINDER'`;
const PREVIOUS_TYPES = `${SETTLEMENT_TYPES}, 'CARD_CUTOFF_REMINDER', ${DEBT_TYPES}, ${REMINDER_TYPES}`;

const CARD_CUTOFF = `"tipo" = 'CARD_CUTOFF_REMINDER' AND "cuenta_id" IS NOT NULL AND "fecha_corte" IS NOT NULL AND "liquidacion_id" IS NULL AND "grupo_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL AND "deuda_hogar_id" IS NULL AND "clave_origen" IS NULL`;
const HOUSEHOLD_DEBT = `"tipo" IN (${DEBT_TYPES}) AND "deuda_hogar_id" IS NOT NULL AND "clave_origen" IS NOT NULL AND "grupo_id" IS NOT NULL AND "actor_id" IS NOT NULL AND "cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "liquidacion_id" IS NULL AND "historial_id" IS NULL`;
const SETTLEMENT = `"cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "deuda_hogar_id" IS NULL AND "clave_origen" IS NULL AND "liquidacion_id" IS NOT NULL AND "grupo_id" IS NOT NULL AND "historial_id" IS NOT NULL AND "actor_id" IS NOT NULL`;

const NO_REMINDER_COLUMNS = `"fecha_vencimiento" IS NULL AND "pago_recurrente_id" IS NULL AND "deuda_personal_id" IS NULL`;
const REMINDER_COMMON = `"fecha_vencimiento" IS NOT NULL AND "clave_origen" IS NOT NULL AND "liquidacion_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL AND "fecha_corte" IS NULL`;
const HOUSEHOLD_SOURCE = `"deuda_hogar_id" IS NOT NULL AND "grupo_id" IS NOT NULL AND "cuenta_id" IS NULL AND "pago_recurrente_id" IS NULL AND "deuda_personal_id" IS NULL`;

const PREVIOUS_ORIGIN = [
    `(${CARD_CUTOFF} AND ${NO_REMINDER_COLUMNS})`,
    `(${HOUSEHOLD_DEBT} AND ${NO_REMINDER_COLUMNS})`,
    `("tipo" <> 'CARD_CUTOFF_REMINDER' AND "tipo" NOT IN (${DEBT_TYPES}, ${REMINDER_TYPES}) AND ${SETTLEMENT} AND ${NO_REMINDER_COLUMNS})`,
    `("tipo" IN ('CARD_PAYMENT_REMINDER', 'INSTALLMENT_CHARGE_REMINDER') AND ${REMINDER_COMMON} AND "cuenta_id" IS NOT NULL AND "pago_recurrente_id" IS NULL AND "deuda_personal_id" IS NULL AND "deuda_hogar_id" IS NULL AND "grupo_id" IS NULL)`,
    `("tipo" = 'RECURRING_PAYMENT_REMINDER' AND ${REMINDER_COMMON} AND "cuenta_id" IS NOT NULL AND "pago_recurrente_id" IS NOT NULL AND "deuda_personal_id" IS NULL AND "deuda_hogar_id" IS NULL AND "grupo_id" IS NULL)`,
    `("tipo" IN ('DEBT_PAYMENT_REMINDER', 'DEBT_COLLECTION_REMINDER') AND ${REMINDER_COMMON} AND ${HOUSEHOLD_SOURCE})`,
    `("tipo" = 'DEBT_COLLECTION_REMINDER' AND ${REMINDER_COMMON} AND "deuda_personal_id" IS NOT NULL AND "deuda_hogar_id" IS NULL AND "grupo_id" IS NULL AND "cuenta_id" IS NULL AND "pago_recurrente_id" IS NULL)`,
].join(" OR ");

const NO_OTHER_ORIGIN = `"liquidacion_id" IS NULL AND "grupo_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL AND "cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "deuda_hogar_id" IS NULL AND "clave_origen" IS NULL AND ${NO_REMINDER_COLUMNS}`;
const ORIGIN = `("tipo" = 'RELEASE_NOTE' AND "novedad_id" IS NOT NULL AND ${NO_OTHER_ORIGIN}) OR ("tipo" <> 'RELEASE_NOTE' AND "novedad_id" IS NULL AND (${PREVIOUS_ORIGIN}))`;

const PREVIOUS_AMOUNT = `"monto_centavos" > 0`;
const AMOUNT = `("tipo" = 'RELEASE_NOTE' AND "monto_centavos" IS NULL) OR ("tipo" <> 'RELEASE_NOTE' AND "monto_centavos" IS NOT NULL AND "monto_centavos" > 0)`;

async function replaceChecks(queryRunner: QueryRunner, types: string, origin: string, amount: string): Promise<void> {
    await queryRunner.query(
        `ALTER TABLE "notificaciones"
            DROP CONSTRAINT "ck_notificaciones_origen",
            DROP CONSTRAINT "ck_notificaciones_tipo",
            DROP CONSTRAINT "ck_notificaciones_monto"`,
    );
    await queryRunner.query(
        `ALTER TABLE "notificaciones"
            ADD CONSTRAINT "ck_notificaciones_tipo" CHECK ("tipo" IN (${types})),
            ADD CONSTRAINT "ck_notificaciones_origen" CHECK (${origin}),
            ADD CONSTRAINT "ck_notificaciones_monto" CHECK (${amount})`,
    );
}

export class ReleaseNoteNotifications1793789400000 implements MigrationInterface {
    readonly name = "ReleaseNoteNotifications1793789400000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "notificaciones" ADD COLUMN "novedad_id" uuid`);
        await queryRunner.query(
            `ALTER TABLE "notificaciones" ADD CONSTRAINT "fk_notificaciones_novedad" FOREIGN KEY ("novedad_id") REFERENCES "novedades"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(`ALTER TABLE "notificaciones" ALTER COLUMN "monto_centavos" DROP NOT NULL`);
        await replaceChecks(queryRunner, `${PREVIOUS_TYPES}, 'RELEASE_NOTE'`, ORIGIN, AMOUNT);
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_notificaciones_novedad" ON "notificaciones" ("usuario_id", "novedad_id") WHERE "novedad_id" IS NOT NULL`,
        );
    }

    // Revertir borra los avisos de novedades: el esquema anterior no los representa.
    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "uq_notificaciones_novedad"`);
        await queryRunner.query(`DELETE FROM "notificaciones" WHERE "tipo" = 'RELEASE_NOTE'`);
        await replaceChecks(queryRunner, PREVIOUS_TYPES, PREVIOUS_ORIGIN, PREVIOUS_AMOUNT);
        await queryRunner.query(`ALTER TABLE "notificaciones" ALTER COLUMN "monto_centavos" SET NOT NULL`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP CONSTRAINT "fk_notificaciones_novedad"`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP COLUMN "novedad_id"`);
    }
}
