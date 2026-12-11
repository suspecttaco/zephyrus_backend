import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { RefreshRevocationReason, RefreshSession } from "../src/domain/entities/refresh-session.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { DAY_MS, SESSION_START } from "./support/session-clock.js";

const LIFETIMES = { idleTtlMs: 7 * DAY_MS, absoluteTtlMs: 30 * DAY_MS };
const at = (days: number): Date => new Date(SESSION_START.getTime() + days * DAY_MS);

function hashOf(label: string): string {
    return hashRefreshToken(label.padEnd(43, "x"));
}

function open(now: Date = SESSION_START): RefreshSession {
    return RefreshSession.open(
        {
            id: randomUUID(),
            familyId: randomUUID(),
            userId: randomUUID(),
            tokenHash: hashOf("first"),
            accessTokenId: randomUUID(),
            accessExpiresAt: new Date(now.getTime() + 3_600_000),
        },
        LIFETIMES,
        now,
    );
}

function next(label: string) {
    return { id: randomUUID(), tokenHash: hashOf(label), accessTokenId: randomUUID(), accessExpiresAt: at(1) };
}

void test("R4: open vence a los 7 dias por inactividad y arranca la familia", () => {
    const session = open();
    assert.equal(session.expiresAt.getTime(), at(7).getTime());
    assert.equal(session.familyStartedAt.getTime(), SESSION_START.getTime());
    assert.equal(session.parentId, null);
    assert.equal(session.isUsed(), false);
    assert.equal(session.isRevoked(), false);
});

void test("R4: dia 6 renueva y dia 8 sin uso ya esta vencido (el limite exacto vence)", () => {
    const session = open();
    assert.equal(session.isExpired(at(6)), false);
    assert.equal(session.isExpired(new Date(at(7).getTime() - 1)), false);
    assert.equal(session.isExpired(at(7)), true);
    assert.equal(session.isExpired(at(8)), true);
});

void test("R4: rotate desliza la ventana y conserva familia, inicio y usuario", () => {
    const session = open();
    const { consumed, child } = session.rotate(next("second"), LIFETIMES, at(6));
    assert.equal(consumed.usedAt?.getTime(), at(6).getTime());
    assert.equal(child.parentId, session.id);
    assert.equal(child.familyId, session.familyId);
    assert.equal(child.userId, session.userId);
    assert.equal(child.familyStartedAt.getTime(), SESSION_START.getTime());
    assert.equal(child.expiresAt.getTime(), at(13).getTime());
    assert.equal(session.usedAt, null);
});

void test("R4: el ultimo token se capa al tope absoluto y nunca lo supera", () => {
    let session = open();
    for (const day of [6, 12, 18, 24]) session = session.rotate(next(`d${String(day)}`), LIFETIMES, at(day)).child;
    assert.equal(session.expiresAt.getTime(), at(30).getTime());
    const last = session.rotate(next("d29"), LIFETIMES, at(29)).child;
    assert.equal(last.expiresAt.getTime(), at(30).getTime());
    assert.equal(last.isExpired(at(30)), true);
});

void test("R6: withinGrace incluye el limite exacto y excluye un milisegundo despues", () => {
    const used = open().consume(SESSION_START);
    const graceMs = 10_000;
    assert.equal(used.withinGrace(new Date(SESSION_START.getTime() + graceMs), graceMs), true);
    assert.equal(used.withinGrace(new Date(SESSION_START.getTime() + graceMs + 1), graceMs), false);
    assert.equal(open().withinGrace(SESSION_START, graceMs), false);
});

void test("R5: revoke fija motivo y fecha una sola vez", () => {
    const session = open();
    const revoked = session.revoke(RefreshRevocationReason.REUSE, at(1));
    assert.equal(revoked.isRevoked(), true);
    assert.equal(revoked.revokedReason, "reuse");
    assert.equal(revoked.revokedAt?.getTime(), at(1).getTime());
    const again = revoked.revoke(RefreshRevocationReason.LOGOUT, at(2));
    assert.equal(again.revokedReason, "reuse");
    assert.equal(again.revokedAt?.getTime(), at(1).getTime());
    assert.equal(session.isRevoked(), false);
});

void test("R10: restore rechaza hashes que no son SHA-256 hexadecimal y vencimientos no posteriores", () => {
    const base = open();
    const props = {
        id: base.id,
        familyId: base.familyId,
        userId: base.userId,
        tokenHash: base.tokenHash,
        createdAt: base.createdAt,
        expiresAt: base.expiresAt,
        familyStartedAt: base.familyStartedAt,
        usedAt: null,
        parentId: null,
        revokedAt: null,
        revokedReason: null,
        accessTokenId: base.accessTokenId,
        accessExpiresAt: base.accessExpiresAt,
    };
    assert.throws(() => RefreshSession.restore({ ...props, tokenHash: "plain-token" }), DomainValidationError);
    assert.throws(() => RefreshSession.restore({ ...props, expiresAt: props.createdAt }), DomainValidationError);
});
