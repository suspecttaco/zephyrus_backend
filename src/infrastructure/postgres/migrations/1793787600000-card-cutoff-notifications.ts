import type { MigrationInterface, QueryRunner } from "typeorm";

const SETTLEMENT_TYPES = `'SETTLEMENT_CREATED', 'SETTLEMENT_NOTIFIED', 'SETTLEMENT_PAYMENT_DECLARED', 'SETTLEMENT_PAYMENT_REJECTED', 'SETTLEMENT_VERIFIED', 'SETTLEMENT_CANCELLED'`;
const SETTLEMENT_COLUMNS = ["liquidacion_id", "grupo_id", "historial_id", "actor_id"];

export class CardCutoffNotifications1793787600000 implements MigrationInterface {
    readonly name = "CardCutoffNotifications1793787600000";

    async up(queryRunner: QueryRunner): Promise<void> {
        for (const column of SETTLEMENT_COLUMNS) {
            await queryRunner.query(`ALTER TABLE "notificaciones" ALTER COLUMN "${column}" DROP NOT NULL`);
        }
        await queryRunner.query(`ALTER TABLE "notificaciones" ADD COLUMN "cuenta_id" uuid`);
        await queryRunner.query(`ALTER TABLE "notificaciones" ADD COLUMN "fecha_corte" date`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP CONSTRAINT "ck_notificaciones_tipo"`);
        await queryRunner.query(
            `ALTER TABLE "notificaciones" ADD CONSTRAINT "ck_notificaciones_tipo" CHECK ("tipo" IN (${SETTLEMENT_TYPES}, 'CARD_CUTOFF_REMINDER'))`,
        );
        await queryRunner.query(
            `ALTER TABLE "notificaciones" ADD CONSTRAINT "ck_notificaciones_origen" CHECK (
                ("tipo" = 'CARD_CUTOFF_REMINDER' AND "cuenta_id" IS NOT NULL AND "fecha_corte" IS NOT NULL
                    AND "liquidacion_id" IS NULL AND "grupo_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL)
                OR ("tipo" <> 'CARD_CUTOFF_REMINDER' AND "cuenta_id" IS NULL AND "fecha_corte" IS NULL
                    AND "liquidacion_id" IS NOT NULL AND "grupo_id" IS NOT NULL AND "historial_id" IS NOT NULL AND "actor_id" IS NOT NULL))`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_notificaciones_corte_usuario" ON "notificaciones" ("cuenta_id", "fecha_corte", "usuario_id") WHERE "cuenta_id" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_accounts_credit_cut_off" ON "accounts" ("id") WHERE "type" = 'CREDIT' AND "cut_off_day" IS NOT NULL`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "ix_accounts_credit_cut_off"`);
        await queryRunner.query(`DROP INDEX "uq_notificaciones_corte_usuario"`);
        await queryRunner.query(`DELETE FROM "notificaciones" WHERE "tipo" = 'CARD_CUTOFF_REMINDER'`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP CONSTRAINT "ck_notificaciones_origen"`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP CONSTRAINT "ck_notificaciones_tipo"`);
        await queryRunner.query(
            `ALTER TABLE "notificaciones" ADD CONSTRAINT "ck_notificaciones_tipo" CHECK ("tipo" IN (${SETTLEMENT_TYPES}))`,
        );
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP COLUMN "fecha_corte"`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP COLUMN "cuenta_id"`);
        for (const column of SETTLEMENT_COLUMNS) {
            await queryRunner.query(`ALTER TABLE "notificaciones" ALTER COLUMN "${column}" SET NOT NULL`);
        }
    }
}
