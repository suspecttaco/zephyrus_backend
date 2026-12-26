import type { SelectQueryBuilder } from "typeorm";
import { normalizeContactName } from "../../domain/entities/contact.js";
import type { Contact } from "../../domain/entities/contact.js";
import type {
    ContactCounts,
    ContactSearchQuery,
    ContactSortField,
    IContactRepository,
} from "../../domain/repositories/contact-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { stripAccents } from "../../domain/search-text.js";
import { foldedSql } from "./accent-folding.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toContact, toContactRow } from "./row-mappers.js";
import { contactSchema, type ContactRow } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

// COLLATE "C" para ordenar por punto de código, igual que el adaptador en memoria.
const SORT_COLUMNS: Readonly<Record<ContactSortField, string>> = {
    name: 'c.nombre COLLATE "C"',
    createdAt: "c.creado_en",
};

interface CountRow {
    activos: string;
    totales: string;
}

function applyTextFilter(builder: SelectQueryBuilder<ContactRow>, text: string): void {
    const needle = stripAccents(normalizeContactName(text));
    // strpos(x, '') devuelve 1: sin este corte se listaría todo.
    if (needle === "") {
        builder.andWhere("FALSE");
        return;
    }
    const name = foldedSql("c.nombre_normalizado");
    const email = foldedSql("coalesce(c.correo, '')");
    // strpos y no LIKE: el texto del usuario nunca se interpreta como patrón (% y _ son literales).
    builder.andWhere(`(strpos(${name}, :text) > 0 OR strpos(${email}, :text) > 0)`, { text: needle });
}

export class PostgresContactRepository extends PostgresRepository implements IContactRepository {
    findById(id: string): Promise<Contact | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(contactSchema).findOne({ where: { id: id.toLowerCase() } });
            return row ? toContact(row) : null;
        });
    }

    findByEmail(ownerUserId: string, email: string): Promise<Contact | null> {
        if (!isUuid(ownerUserId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(contactSchema)
                .findOne({ where: { usuario_id: ownerUserId.toLowerCase(), correo: email.trim().toLowerCase() } });
            return row ? toContact(row) : null;
        });
    }

    findActiveByNormalizedName(ownerUserId: string, normalizedName: string): Promise<Contact | null> {
        if (!isUuid(ownerUserId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(contactSchema)
                .createQueryBuilder("c")
                .where("c.usuario_id = :ownerUserId", { ownerUserId: ownerUserId.toLowerCase() })
                .andWhere("c.nombre_normalizado = :name", { name: normalizedName })
                .andWhere("c.archivado_en IS NULL")
                .getOne();
            return row ? toContact(row) : null;
        });
    }

    search(query: ContactSearchQuery): Promise<Page<Contact>> {
        if (!isUuid(query.ownerUserId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(contactSchema)
                .createQueryBuilder("c")
                .where("c.usuario_id = :ownerUserId", { ownerUserId: query.ownerUserId.toLowerCase() });
            if (query.archived !== undefined) {
                builder.andWhere(query.archived ? "c.archivado_en IS NOT NULL" : "c.archivado_en IS NULL");
            }
            if (query.text !== undefined) applyTextFilter(builder, query.text);
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "name"], "c.id", query.order ?? "asc");
            return pageWithTotal(builder, query, toContact);
        });
    }

    // Dueño y fecha de alta son inmutables: solo lo editable se reescribe.
    save(contact: Contact): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(contactSchema)
                .values(toContactRow(contact))
                .orUpdate(["nombre", "nombre_normalizado", "correo", "archivado_en", "actualizado_en"], ["id"])
                .updateEntity(false)
                .execute();
        });
    }

    delete(id: string): Promise<void> {
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(contactSchema).delete({ id: id.toLowerCase() });
        });
    }

    deleteByUser(ownerUserId: string): Promise<void> {
        if (!isUuid(ownerUserId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(contactSchema).delete({ usuario_id: ownerUserId.toLowerCase() });
        });
    }

    countByOwner(ownerUserId: string): Promise<ContactCounts> {
        if (!isUuid(ownerUserId)) return Promise.resolve({ active: 0, total: 0 });
        return this.guard(async () => {
            const rows = await this.manager.query<CountRow[]>(
                `SELECT count(*) FILTER (WHERE "archivado_en" IS NULL) AS "activos", count(*) AS "totales"
                 FROM "contactos" WHERE "usuario_id" = $1`,
                [ownerUserId.toLowerCase()],
            );
            return { active: Number(rows[0].activos), total: Number(rows[0].totales) };
        });
    }

    // El bloqueo es de transacción: se libera al confirmar o revertir la unidad de trabajo. Serializa las altas y
    // restauraciones de un dueño para que el conteo de límites y la unicidad no se evalúen sobre datos viejos.
    lockOwner(ownerUserId: string): Promise<void> {
        return this.guard(async () => {
            await this.manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
                `contactos:${ownerUserId.toLowerCase()}`,
            ]);
        });
    }
}
