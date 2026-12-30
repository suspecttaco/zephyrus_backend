import type { PersonalDebt } from "../../domain/entities/personal-debt.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    IPersonalDebtRepository,
    PersonalDebtSearchQuery,
    PersonalDebtSortField,
} from "../../domain/repositories/personal-debt-repository.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toPersonalDebt, toPersonalDebtRow } from "./row-mappers.js";
import { personalDebtSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<PersonalDebtSortField, string>> = {
    createdAt: "d.creado_en",
    date: "d.fecha",
    amountInCents: "d.monto_centavos",
    remainingInCents: "(d.monto_centavos - d.cobrado_centavos)",
};

interface SumRow {
    total: string | null;
}

export class PostgresPersonalDebtRepository extends PostgresRepository implements IPersonalDebtRepository {
    findById(id: string): Promise<PersonalDebt | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(personalDebtSchema)
                .findOne({ where: { id: id.toLowerCase() } });
            return row ? toPersonalDebt(row) : null;
        });
    }

    findByIdForUpdate(id: string): Promise<PersonalDebt | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(personalDebtSchema)
                .createQueryBuilder("d")
                .where("d.id = :id", { id: id.toLowerCase() })
                .setLock("pessimistic_write")
                .getOne();
            return row ? toPersonalDebt(row) : null;
        });
    }

    search(query: PersonalDebtSearchQuery): Promise<Page<PersonalDebt>> {
        if (!isUuid(query.creditorUserId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(personalDebtSchema)
                .createQueryBuilder("d")
                .where("d.acreedor_id = :owner", { owner: query.creditorUserId.toLowerCase() });
            if (query.status !== undefined) builder.andWhere("d.estado = :status", { status: query.status });
            if (query.contactId !== undefined)
                builder.andWhere("d.contacto_id = :contactId", { contactId: query.contactId });
            if (query.accountId !== undefined) {
                builder.andWhere("d.cuenta_acreedor_id = :accountId", { accountId: query.accountId });
            }
            if (query.from !== undefined) builder.andWhere("d.fecha >= :from", { from: query.from });
            if (query.to !== undefined) builder.andWhere("d.fecha < :to", { to: query.to });
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "d.id", query.order ?? "desc");
            return pageWithTotal(builder, query, toPersonalDebt);
        });
    }

    findByMovementIds(movementIds: readonly string[]): Promise<PersonalDebt[]> {
        const ids = movementIds.filter(isUuid);
        if (ids.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(personalDebtSchema)
                .createQueryBuilder("d")
                .where("d.movimiento_id = ANY(:ids)", { ids })
                .orderBy("d.creado_en", "ASC")
                .addOrderBy("d.id", "ASC")
                .getMany();
            return rows.map(toPersonalDebt);
        });
    }

    findByPurchase(purchaseId: string): Promise<PersonalDebt[]> {
        if (!isUuid(purchaseId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(personalDebtSchema)
                .find({ where: { compra_plazos_id: purchaseId }, order: { id: "ASC" } });
            return rows.map(toPersonalDebt);
        });
    }

    // Una a una y ascendente: un FOR UPDATE multifila no garantiza bloquear en el orden del ORDER BY.
    findByPurchaseForUpdate(purchaseId: string): Promise<PersonalDebt[]> {
        if (!isUuid(purchaseId)) return Promise.resolve([]);
        return this.guard(async () => {
            const ids = await this.manager
                .getRepository(personalDebtSchema)
                .createQueryBuilder("d")
                .select("d.id", "id")
                .where("d.compra_plazos_id = :purchaseId", { purchaseId })
                .orderBy("d.id", "ASC")
                .getRawMany<{ id: string }>();
            const found: PersonalDebt[] = [];
            for (const { id } of ids) {
                const row = await this.manager
                    .getRepository(personalDebtSchema)
                    .createQueryBuilder("d")
                    .where("d.id = :id", { id })
                    .setLock("pessimistic_write")
                    .getOne();
                if (row) found.push(toPersonalDebt(row));
            }
            return found;
        });
    }

    sumOpenByMovement(movementId: string): Promise<number> {
        if (!isUuid(movementId)) return Promise.resolve(0);
        return this.guard(() => this.sum(`"movimiento_id" = $1 AND "estado" <> 'CANCELLED'`, movementId));
    }

    sumOpenByPurchase(purchaseId: string): Promise<number> {
        if (!isUuid(purchaseId)) return Promise.resolve(0);
        return this.guard(() => this.sum(`"compra_plazos_id" = $1 AND "estado" <> 'CANCELLED'`, purchaseId));
    }

    findOpenByPurchaseAndContact(purchaseId: string, contactId: string): Promise<PersonalDebt | null> {
        if (!isUuid(purchaseId) || !isUuid(contactId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(personalDebtSchema)
                .createQueryBuilder("d")
                .where("d.compra_plazos_id = :purchaseId AND d.contacto_id = :contactId", { purchaseId, contactId })
                .andWhere("d.estado <> 'CANCELLED'")
                .getOne();
            return row ? toPersonalDebt(row) : null;
        });
    }

    countOpenByCreditor(creditorUserId: string): Promise<number> {
        if (!isUuid(creditorUserId)) return Promise.resolve(0);
        return this.guard(async () =>
            this.manager
                .getRepository(personalDebtSchema)
                .count({ where: { acreedor_id: creditorUserId.toLowerCase(), estado: "ACTIVE" } }),
        );
    }

    // El bloqueo es de transacción: se libera al confirmar o revertir. Serializa altas y cobros de un acreedor para
    // que el límite de deudas abiertas no se evalúe sobre datos viejos.
    lockCreditor(creditorUserId: string): Promise<void> {
        return this.guard(async () => {
            await this.manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
                `deudas_personales:${creditorUserId.toLowerCase()}`,
            ]);
        });
    }

    findActiveByCreditor(creditorUserId: string): Promise<PersonalDebt[]> {
        if (!isUuid(creditorUserId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager.getRepository(personalDebtSchema).find({
                where: { acreedor_id: creditorUserId.toLowerCase(), estado: "ACTIVE" },
                order: { creado_en: "ASC", id: "ASC" },
            });
            return rows.map(toPersonalDebt);
        });
    }

    hasOpenForContact(contactId: string): Promise<boolean> {
        if (!isUuid(contactId)) return Promise.resolve(false);
        return this.guard(async () =>
            this.manager
                .getRepository(personalDebtSchema)
                .exists({ where: { contacto_id: contactId, estado: "ACTIVE" } }),
        );
    }

    hasAnyForContact(contactId: string): Promise<boolean> {
        if (!isUuid(contactId)) return Promise.resolve(false);
        return this.guard(async () =>
            this.manager.getRepository(personalDebtSchema).exists({ where: { contacto_id: contactId } }),
        );
    }

    existsAsCreditor(userId: string): Promise<boolean> {
        if (!isUuid(userId)) return Promise.resolve(false);
        return this.guard(async () =>
            this.manager.getRepository(personalDebtSchema).exists({ where: { acreedor_id: userId.toLowerCase() } }),
        );
    }

    findByIdempotencyKey(creditorUserId: string, key: string): Promise<PersonalDebt | null> {
        if (!isUuid(creditorUserId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(personalDebtSchema)
                .findOne({ where: { acreedor_id: creditorUserId.toLowerCase(), clave_idempotencia: key } });
            return row ? toPersonalDebt(row) : null;
        });
    }

    findIdsByCreditor(creditorUserId: string): Promise<string[]> {
        if (!isUuid(creditorUserId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(personalDebtSchema)
                .find({ where: { acreedor_id: creditorUserId.toLowerCase() }, select: { id: true } });
            return rows.map((row) => row.id);
        });
    }

    deleteByCreditor(creditorUserId: string): Promise<void> {
        if (!isUuid(creditorUserId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(personalDebtSchema).delete({ acreedor_id: creditorUserId.toLowerCase() });
        });
    }

    // Acreedor, contacto y origen son inmutables; monto y cuotas cambian al corregir la compra a plazos.
    save(debt: PersonalDebt): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(personalDebtSchema)
                .values(toPersonalDebtRow(debt))
                .orUpdate(
                    [
                        "monto_centavos",
                        "cuotas_total",
                        "cobrado_centavos",
                        "estado",
                        "cuotas_cargadas",
                        "cuotas_adelantadas",
                        "cancelacion_motivo",
                        "cobrado_antes_cancelar_centavos",
                        "liquidada_en",
                        "cancelada_en",
                        "fecha_vencimiento",
                        "actualizado_en",
                    ],
                    ["id"],
                )
                .updateEntity(false)
                .execute();
        });
    }

    private async sum(where: string, param: string): Promise<number> {
        const rows = await this.manager.query<SumRow[]>(
            `SELECT COALESCE(SUM("monto_centavos"), 0) AS "total" FROM "deudas_personales" WHERE ${where}`,
            [param],
        );
        return Number(rows[0].total ?? 0);
    }
}
