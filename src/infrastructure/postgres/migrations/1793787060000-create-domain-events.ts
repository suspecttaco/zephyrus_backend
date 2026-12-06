import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si el catálogo del código crece (un tipo nuevo exige otra migración).
const TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed'`;
const AGGREGATES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user'`;

export class CreateDomainEvents1793787060000 implements MigrationInterface {
    readonly name = "CreateDomainEvents1793787060000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "eventos_dominio" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "tipo" text NOT NULL,
                "agregado" text NOT NULL,
                "agregado_id" uuid NOT NULL,
                "grupo_id" uuid,
                "actor_id" uuid NOT NULL,
                "ip" text,
                "ocurrido_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "payload" jsonb NOT NULL,
                "antes" jsonb,
                "despues" jsonb,
                CONSTRAINT "pk_eventos_dominio" PRIMARY KEY ("id"),
                CONSTRAINT "uq_eventos_dominio_seq" UNIQUE ("seq"),
                CONSTRAINT "ck_eventos_dominio_tipo" CHECK ("tipo" IN (${TYPES})),
                CONSTRAINT "ck_eventos_dominio_agregado" CHECK ("agregado" IN (${AGGREGATES}) AND split_part("tipo", '.', 1) = "agregado"),
                CONSTRAINT "ck_eventos_dominio_payload" CHECK (jsonb_typeof("payload") = 'object'),
                CONSTRAINT "ck_eventos_dominio_antes" CHECK ("antes" IS NULL OR jsonb_typeof("antes") = 'object'),
                CONSTRAINT "ck_eventos_dominio_despues" CHECK ("despues" IS NULL OR jsonb_typeof("despues") = 'object')
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_eventos_dominio_grupo" ON "eventos_dominio" ("grupo_id", "seq")`);
        await queryRunner.query(
            `CREATE INDEX "ix_eventos_dominio_actor" ON "eventos_dominio" ("actor_id", "seq") WHERE "grupo_id" IS NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_eventos_dominio_agregado" ON "eventos_dominio" ("agregado", "agregado_id", "seq")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_eventos_dominio_tipo" ON "eventos_dominio" ("tipo", "seq")`);
        await queryRunner.query(`CREATE INDEX "ix_eventos_dominio_ocurrido_en" ON "eventos_dominio" ("ocurrido_en")`);
        // OR REPLACE: dropSchema de TypeORM (usado por las pruebas) borra las tablas pero no las funciones.
        await queryRunner.query(
            `CREATE OR REPLACE FUNCTION "eventos_dominio_inmutable"() RETURNS trigger AS $$
            BEGIN
                RAISE EXCEPTION 'eventos_dominio es append-only' USING ERRCODE = 'restrict_violation';
            END;
            $$ LANGUAGE plpgsql`,
        );
        // Por fila: TRUNCATE (limpieza de pruebas) no lo dispara.
        await queryRunner.query(
            `CREATE TRIGGER "tr_eventos_dominio_inmutable" BEFORE UPDATE OR DELETE ON "eventos_dominio"
            FOR EACH ROW EXECUTE FUNCTION "eventos_dominio_inmutable"()`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TRIGGER "tr_eventos_dominio_inmutable" ON "eventos_dominio"`);
        await queryRunner.query(`DROP FUNCTION "eventos_dominio_inmutable"()`);
        await queryRunner.query(`DROP TABLE "eventos_dominio"`);
    }
}
