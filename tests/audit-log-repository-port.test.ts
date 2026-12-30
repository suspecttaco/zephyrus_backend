import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { InMemoryAuditLogRepository } from "../src/infrastructure/memory/in-memory-audit-log-repository.js";
import { PostgresAuditLogRepository } from "../src/infrastructure/postgres/postgres-audit-log-repository.js";

const root = join(import.meta.dirname, "..");
const FORBIDDEN = /^(update|delete|remove|save|upsert|truncate|clear|purge)/i;

function methodsOf(prototype: object): string[] {
    return Object.getOwnPropertyNames(prototype).filter((name) => name !== "constructor");
}

void test("R3: el puerto declara append, search y la anonimización al eliminar una cuenta", () => {
    const source = readFileSync(join(root, "src/domain/repositories/audit-log-repository.ts"), "utf8");
    const body = /export interface IAuditLogRepository \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
    const members = [...body.matchAll(/^\s{4}(\w+)\(/gm)].map((match) => match[1]);
    assert.deepEqual(members, ["append", "search", "eraseActor"]);
});

void test("R3/R16: los adaptadores memory y Postgres no exponen update, delete, save ni remove", () => {
    for (const prototype of [InMemoryAuditLogRepository.prototype, PostgresAuditLogRepository.prototype]) {
        const methods = methodsOf(prototype);
        assert.deepEqual(
            methods.filter((name) => FORBIDDEN.test(name)),
            [],
            methods.join(","),
        );
        for (const required of ["append", "search"]) assert.ok(methods.includes(required), required);
    }
});

void test("R3: AuditSearchQuery acepta actor, entidad, entityId, accion, rango, paginacion y orden", () => {
    const source = readFileSync(join(root, "src/domain/repositories/audit-log-repository.ts"), "utf8");
    for (const field of ["actorId", "entity", "entityId", "action", "from", "to"]) {
        assert.match(source, new RegExp(`\\n\\s+${field}\\?: `), field);
    }
    assert.match(source, /extends PageQuery, SortQuery<"sequence" \| "occurredAt">/);
});

void test("R16: ningun archivo de src crea jobs de purga ni sentencias de borrado sobre audit_logs", () => {
    const walk = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
        );
    // Los down de las migraciones que extienden el catalogo son las unicas excepciones declaradas: borran solo las filas
    // de su propio catalogo (seguridad, prestamos, inversiones, listas de compras, contactos, deudas, pagos recurrentes, sesiones renovables, cuenta, códigos de cambio, fecha de asiento, acceso con Google, edicion de compras), con el trigger deshabilitado, para poder estrechar el CHECK.
    const reversibleCatalogMigrations = [
        "1793787240000-add-security-audit-to-audit-logs.ts",
        "1793787420000-create-loans.ts",
        "1793787480000-create-investments.ts",
        "1793787540000-create-shopping-lists.ts",
        "1793787780000-installments-auto-charge.ts",
        "1793787900000-create-contacts.ts",
        "1793787960000-create-personal-debts.ts",
        "1793788080000-create-household-debts.ts",
        "1793788200000-recurring-payments.ts",
        "1793788260000-session-refresh.ts",
        "1793788320000-user-preferences.ts",
        "1793788440000-account-recovery.ts",
        "1793788500000-account-change-code.ts",
        "1793788560000-account-deletion.ts",
        "1793788740000-installment-posting-date.ts",
        "1793788800000-google-sign-in.ts",
        "1793788980000-account-support.ts",
        "1793789100000-payment-reminders.ts",
        "1793789220000-installment-purchase-edit.ts",
        // Borrar una cuenta anula sus datos personales en la bitácora, nunca la fila.
        "postgres-audit-log-repository.ts",
    ];
    for (const file of walk(join(root, "src")).filter((candidate) => /\.(ts|js)$/.test(candidate))) {
        if (reversibleCatalogMigrations.some((name) => file.endsWith(name))) continue;
        const source = readFileSync(file, "utf8");
        assert.doesNotMatch(
            source,
            /DELETE\s+FROM\s+"?audit_logs|UPDATE\s+"?audit_logs|TRUNCATE[^;`]*audit_logs/i,
            file,
        );
        assert.doesNotMatch(source, /auditLogRepository\.(delete|remove|purge|update|save)/, file);
    }
});
