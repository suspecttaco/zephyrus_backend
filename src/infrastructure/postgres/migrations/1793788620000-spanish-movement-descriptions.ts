import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los textos del código cambian después.
// El adelanto de una mensualidad va antes que el plural, que también lo reconocería.
const INSTALLMENT_UP = [
    ["^Installment payment: ", "Pago de mensualidad: "],
    ["^Installment charge ([0-9]+/[0-9]+): ", "Cargo de mensualidad \\1: "],
    ["^Advance of 1 installment\\(s\\): ", "Adelanto de 1 mensualidad: "],
    ["^Advance of ([0-9]+) installment\\(s\\): ", "Adelanto de \\1 mensualidades: "],
    ["^Prepayment: ", "Adelanto por monto: "],
] as const;

const INSTALLMENT_DOWN = [
    ["^Pago de mensualidad: ", "Installment payment: "],
    ["^Cargo de mensualidad ([0-9]+/[0-9]+): ", "Installment charge \\1: "],
    ["^Adelanto de 1 mensualidad: ", "Advance of 1 installment(s): "],
    ["^Adelanto de ([0-9]+) mensualidades: ", "Advance of \\1 installment(s): "],
    ["^Adelanto por monto: ", "Prepayment: "],
] as const;

async function renameInstallmentMovements(
    queryRunner: QueryRunner,
    replacements: readonly (readonly [string, string])[],
): Promise<void> {
    for (const [pattern, replacement] of replacements) {
        await queryRunner.query(
            `UPDATE "movements" SET "description" = regexp_replace("description", $1, $2)
             WHERE "installment_purchase_id" IS NOT NULL AND "type" = 'EXPENSE' AND "description" ~ $1`,
            [pattern, replacement],
        );
    }
}

// Sin marca de texto por omisión: solo la igualdad exacta con el nombre actual de la tarjeta lo identifica.
async function renameCardPayments(queryRunner: QueryRunner, from: string, to: string): Promise<void> {
    await queryRunner.query(
        `UPDATE "movements" m SET "description" = $2::text || a."name"
         FROM "accounts" a
         WHERE a."id" = m."destination_account_id" AND a."type" = 'CREDIT'
           AND m."type" = 'TRANSFER' AND m."description" = $1::text || a."name"`,
        [from, to],
    );
}

async function renameCollections(queryRunner: QueryRunner, from: string, to: string): Promise<void> {
    await queryRunner.query(
        `UPDATE "movements" SET "description" = regexp_replace("description", $1, $2)
         WHERE "cobro_deuda_personal_id" IS NOT NULL AND "type" = 'INCOME' AND "description" ~ $1`,
        [`^${from}`, to],
    );
}

export class SpanishMovementDescriptions1793788620000 implements MigrationInterface {
    name = "SpanishMovementDescriptions1793788620000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await renameInstallmentMovements(queryRunner, INSTALLMENT_UP);
        await renameCardPayments(queryRunner, "Card payment: ", "Pago de tarjeta: ");
        await renameCollections(queryRunner, "Devolucion: ", "Devolución: ");
        // La descripción del préstamo es editable: solo se toca si sigue siendo la del evento de creación. El evento
        // ya lleva tilde en los préstamos creados después de subir, que tras revertir también deben recuperarla.
        await queryRunner.query(
            `UPDATE "movements" m SET "description" = regexp_replace(m."description", '^Prestamo: ', 'Préstamo: ')
             FROM "eventos_dominio" e
             WHERE e."agregado" = 'movement' AND e."agregado_id" = m."id" AND e."tipo" = 'movement.created'
               AND m."es_prestamo_efectivo" AND m."description" ~ '^Prestamo: '
               AND e."despues"->>'description' IN
                   (m."description", regexp_replace(m."description", '^Prestamo: ', 'Préstamo: '))`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await renameInstallmentMovements(queryRunner, INSTALLMENT_DOWN);
        await renameCardPayments(queryRunner, "Pago de tarjeta: ", "Card payment: ");
        await renameCollections(queryRunner, "Devolución: ", "Devolucion: ");
        // El evento puede llevar el texto sin tilde (anterior a la migración) o con ella (posterior).
        await queryRunner.query(
            `UPDATE "movements" m SET "description" = regexp_replace(m."description", '^Préstamo: ', 'Prestamo: ')
             FROM "eventos_dominio" e
             WHERE e."agregado" = 'movement' AND e."agregado_id" = m."id" AND e."tipo" = 'movement.created'
               AND m."es_prestamo_efectivo" AND m."description" ~ '^Préstamo: '
               AND m."description" = regexp_replace(e."despues"->>'description', '^Prestamo: ', 'Préstamo: ')`,
        );
    }
}
