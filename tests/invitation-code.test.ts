import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
    INVITATION_CODE_ALPHABET,
    formatInvitationCode,
    generateInvitationCode,
    hashInvitationCode,
    normalizeInvitationCode,
} from "../src/application/invitation-code.js";
import {
    HOUSEHOLD_INVITATION_TTL_MS,
    HouseholdInvitation,
    INVITATION_ROLES,
} from "../src/domain/entities/household-invitation.js";
import { GroupRole } from "../src/domain/enums.js";

void test("N100 R2: el código tiene 12 caracteres del alfabeto, se muestra en bloques y se guarda como SHA-256", () => {
    assert.equal(INVITATION_CODE_ALPHABET, "0123456789ABCDEFGHJKMNPQRSTVWXYZ");
    const codes = Array.from({ length: 500 }, generateInvitationCode);
    for (const code of codes) assert.match(code, /^[0-9A-HJKMNP-TV-Z]{12}$/);
    assert.equal(new Set(codes).size, codes.length);
    assert.equal(new Set(codes.join("")).size, INVITATION_CODE_ALPHABET.length);
    assert.equal(formatInvitationCode("0123456789AB"), "0123-4567-89AB");
    assert.equal(hashInvitationCode("0123456789AB"), createHash("sha256").update("0123456789AB").digest("hex"));
});

void test("N100 R10: la lectura tolera minúsculas, espacios, guiones y las letras O, I y L", () => {
    for (const input of ["0110-ABCD-EFGH", "o1l0 abcd efgh", " OIlo-abcd-EFGH ", "0110ABCDEFGH"]) {
        assert.equal(normalizeInvitationCode(input), "0110ABCDEFGH", input);
    }
});

void test("N100 R11: un texto que no es un código no se interpreta", () => {
    for (const input of ["", "1234", "0123456789ABC", "UUUU-UUUU-UUUU", "0123_4567_89AB", "ñ123456789AB"]) {
        assert.equal(normalizeInvitationCode(input), null, input);
    }
});

void test("N100 R3, R4: concede miembro o lector, vence a los 7 días y deja de valer al usarse o revocarse", () => {
    assert.deepEqual([...INVITATION_ROLES], [GroupRole.MEMBER, GroupRole.READER]);
    assert.equal(HOUSEHOLD_INVITATION_TTL_MS, 7 * 86_400_000);
    const now = new Date("2026-12-01T00:00:00.000Z");
    const invitation = HouseholdInvitation.issue({
        id: "i",
        groupId: "g",
        createdBy: "u",
        role: GroupRole.MEMBER,
        codeHash: "h",
        now,
    });
    const at = (offset: number): Date => new Date(now.getTime() + offset);
    assert.equal(invitation.expiresAt.getTime(), at(HOUSEHOLD_INVITATION_TTL_MS).getTime());
    assert.equal(invitation.isPending(at(HOUSEHOLD_INVITATION_TTL_MS - 1)), true);
    assert.equal(invitation.isPending(at(HOUSEHOLD_INVITATION_TTL_MS)), false);
    assert.equal(invitation.use("v", now).isPending(now), false);
    assert.equal(invitation.revoke(now).isPending(now), false);
});
