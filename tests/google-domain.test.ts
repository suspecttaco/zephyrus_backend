import { test } from "node:test";
import assert from "node:assert/strict";
import { openGoogleFlow, sealGoogleFlow } from "../src/application/google-flow-state.js";
import type { GoogleFlowState } from "../src/application/google-flow-state.js";
import { User } from "../src/domain/entities/user.js";
import { isGoogleAuthoritative } from "../src/domain/google-identity.js";
import { FLOW_KEY } from "./support/google-support.js";

const AT = new Date("2026-12-27T10:00:00.000Z");

void test("N95 R12, R13: Google solo manda sobre Gmail y sobre los dominios de Workspace", () => {
    assert.equal(isGoogleAuthoritative({ email: "a@gmail.com", hostedDomain: null }), true);
    assert.equal(isGoogleAuthoritative({ email: "a@empresa.test", hostedDomain: "empresa.test" }), true);
    assert.equal(isGoogleAuthoritative({ email: "a@empresa.test", hostedDomain: null }), false);
    assert.equal(isGoogleAuthoritative({ email: "a@gmail.com.atacante.test", hostedDomain: null }), false);
});

void test("N95 R22: el usuario vincula, desvincula y al borrarse no conserva datos de Google", () => {
    const user = User.create({ id: "u", email: "a@example.test", passwordHash: null, name: "Ana" });
    assert.equal(user.hasPassword(), false);
    const linked = user.linkGoogle({ subject: "s", email: "A@Gmail.com", linkedAt: AT });
    assert.deepEqual(linked.google, { subject: "s", email: "a@gmail.com", linkedAt: AT });
    assert.equal(user.google, null);
    assert.equal(linked.unlinkGoogle().google, null);
    assert.equal(linked.anonymize(AT, "!").google, null);
});

void test("N95 R4: el estado firmado no admite manipulación, otra clave ni caducidad", () => {
    const flow: GoogleFlowState = {
        state: "s",
        nonce: "n",
        codeVerifier: "v",
        intent: "login",
        exp: Math.floor(AT.getTime() / 1000) + 600,
    };
    const sealed = sealGoogleFlow(FLOW_KEY, flow);
    assert.deepEqual(openGoogleFlow(FLOW_KEY, sealed, AT), flow);
    assert.equal(openGoogleFlow(FLOW_KEY, sealed, new Date(AT.getTime() + 600_000)), null);
    assert.equal(openGoogleFlow(Buffer.alloc(32), sealed, AT), null);
    const forged = Buffer.from(JSON.stringify({ ...flow, state: "otro" })).toString("base64url");
    assert.equal(openGoogleFlow(FLOW_KEY, `${forged}.${sealed.split(".")[1]}`, AT), null);
    assert.equal(openGoogleFlow(FLOW_KEY, `${sealed}.x`, AT), null);
});
