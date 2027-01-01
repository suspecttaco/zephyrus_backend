import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: lo publicado antes de guardar las novedades en la base. Sin aviso, solo historial.
const HISTORY = [
    {
        id: "a1f0c2d4-7b15-4c8e-9d21-20261222a001",
        date: "2026-12-22",
        text: `Primera versión publicada de la app.

- La mensualidad de una compra hecha el mismo día del corte ya se puede pagar, según tu zona horaria.`,
    },
    {
        id: "a1f0c2d4-7b15-4c8e-9d21-20261224a002",
        date: "2026-12-24",
        text: `Diseño renovado y más control sobre tu cuenta.

- Toda la app tiene un diseño nuevo, con el menú arriba en la computadora y abajo en el teléfono.
- Los formularios se abren sobre la pantalla en la que estás, y movimientos y compras a plazos comparten una sola vista.
- Puedes verificar tu correo y recuperar tu contraseña; para cambiar la contraseña o el correo te enviamos un código.
- Puedes eliminar tu cuenta desde el Perfil; antes verás lo que tienes pendiente en cada hogar.
- Para agregar a alguien a un hogar basta su correo, y ves el nombre de cada integrante.
- Ves las compras a plazos de todas tus tarjetas en un solo lugar.
- El monto a pagar sale del estado de cuenta ya cerrado, y el total del mes incluye lo gastado después del corte.
- Reintentar un gasto compartido ya no lo duplica.
- La sesión se conserva aunque el servidor tarde en responder.`,
    },
    {
        id: "a1f0c2d4-7b15-4c8e-9d21-20261225a003",
        date: "2026-12-25",
        text: `Las mensualidades se cargan solas.

- Cada mensualidad aparece cargada al abrir su ciclo; ya no hay que pagarla una por una y puedes seguir adelantando pagos. Tus compras vigentes se ajustaron.
- En gastos, ingresos y compras a plazos puedes indicar la «Fecha de asiento», para que cuenten en el ciclo en que el banco los registró.
- «Debes este mes» muestra por separado lo pendiente del último corte y lo gastado después.
- Se corrigieron las cifras del ciclo de cada tarjeta y de los cortes de la agenda.
- La búsqueda de movimientos, categorías y contactos encuentra las palabras con o sin acentos.
- Los textos que genera la app salen en español y con acentos.`,
    },
];

export class LoadReleaseNotesHistory1793789340000 implements MigrationInterface {
    readonly name = "LoadReleaseNotesHistory1793789340000";

    async up(queryRunner: QueryRunner): Promise<void> {
        for (const { id, date, text } of HISTORY) {
            await queryRunner.query(
                `INSERT INTO "novedades"
                    ("id", "fecha", "texto", "estado", "avisar", "created_at", "updated_at", "primera_publicacion_at")
                 VALUES ($1, $2, $3, 'PUBLISHED', false, $4, $4, $4)
                 ON CONFLICT ("fecha") DO NOTHING`,
                [id, date, text, `${date}T00:00:00.000Z`],
            );
        }
    }

    // Pierde las correcciones hechas a estas tres entradas: volver a subir restaura el texto original.
    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DELETE FROM "novedades" WHERE "id" = ANY($1::uuid[])`, [HISTORY.map(({ id }) => id)]);
    }
}
