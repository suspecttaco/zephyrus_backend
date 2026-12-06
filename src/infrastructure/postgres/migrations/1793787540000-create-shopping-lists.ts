import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen (un tipo nuevo exige otra migración).
const PREVIOUS_DOMAIN_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered'`;
const SHOPPING_LIST_TYPES = `'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased'`;
const PREVIOUS_AGGREGATES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user', 'loan', 'investment'`;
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

export class CreateShoppingLists1793787540000 implements MigrationInterface {
    readonly name = "CreateShoppingLists1793787540000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "listas_compras" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "grupo_id" uuid NOT NULL,
                "creado_por" uuid NOT NULL,
                "nombre" text NOT NULL,
                "estado" text NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_listas_compras" PRIMARY KEY ("id"),
                CONSTRAINT "fk_listas_compras_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_listas_compras_creador" FOREIGN KEY ("creado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_listas_compras_nombre" CHECK (char_length(btrim("nombre")) BETWEEN 1 AND 120),
                CONSTRAINT "ck_listas_compras_estado" CHECK ("estado" IN ('OPEN', 'PURCHASED', 'CANCELLED'))
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_listas_compras_grupo" ON "listas_compras" ("grupo_id", "seq")`);
        await queryRunner.query(
            `CREATE INDEX "ix_listas_compras_grupo_estado" ON "listas_compras" ("grupo_id", "estado")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_listas_compras_creado_por" ON "listas_compras" ("creado_por")`);

        await queryRunner.query(
            `CREATE TABLE "items_lista_compras" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "lista_id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "agregado_por" uuid NOT NULL,
                "nombre" text NOT NULL,
                "cantidad" integer NOT NULL,
                "precio_estimado_centavos" bigint,
                "comprado_por" uuid,
                "precio_compra_centavos" bigint,
                "comprado_en" TIMESTAMP WITH TIME ZONE,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_items_lista_compras" PRIMARY KEY ("id"),
                CONSTRAINT "fk_items_lista_compras_lista" FOREIGN KEY ("lista_id") REFERENCES "listas_compras"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_items_lista_compras_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_items_lista_compras_agregador" FOREIGN KEY ("agregado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_items_lista_compras_comprador" FOREIGN KEY ("comprado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_items_lista_compras_nombre" CHECK (char_length(btrim("nombre")) BETWEEN 1 AND 120),
                CONSTRAINT "ck_items_lista_compras_cantidad" CHECK ("cantidad" BETWEEN 1 AND 9999),
                CONSTRAINT "ck_items_lista_compras_precio_estimado" CHECK ("precio_estimado_centavos" IS NULL OR "precio_estimado_centavos" > 0),
                CONSTRAINT "ck_items_lista_compras_precio_compra" CHECK ("precio_compra_centavos" IS NULL OR "precio_compra_centavos" > 0),
                CONSTRAINT "ck_items_lista_compras_compra" CHECK (("comprado_por" IS NULL) = ("precio_compra_centavos" IS NULL) AND ("comprado_por" IS NULL) = ("comprado_en" IS NULL))
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_items_lista_compras_lista" ON "items_lista_compras" ("lista_id", "seq")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_items_lista_compras_grupo_id" ON "items_lista_compras" ("grupo_id")`);
        await queryRunner.query(
            `CREATE INDEX "ix_items_lista_compras_agregado_por" ON "items_lista_compras" ("agregado_por")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_items_lista_compras_comprado_por" ON "items_lista_compras" ("comprado_por") WHERE "comprado_por" IS NOT NULL`,
        );

        await replaceEventChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${SHOPPING_LIST_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'shopping_list'`,
        );
        await replaceAuditChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${SHOPPING_LIST_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'shopping_list'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Los eventos de listas se borran antes de restaurar los CHECK (no los admitirían); es una reversión de
        // esquema de desarrollo y los triggers de inmutabilidad se rehabilitan en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "agregado" = 'shopping_list'`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "entidad" = 'shopping_list'`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);

        await replaceAuditChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);

        await queryRunner.query(`DROP TABLE "items_lista_compras"`);
        await queryRunner.query(`DROP TABLE "listas_compras"`);
    }
}
