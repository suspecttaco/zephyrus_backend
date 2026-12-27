import { test } from "node:test";
import assert from "node:assert/strict";
import { allSecurity } from "./support/security-audit.js";
import {
    withGoogleRig,
    consent,
    cookieNamed,
    outcomeOf,
    returnFromGoogle,
    startGoogleFlow,
} from "./support/google-support.js";
import type { GoogleRig } from "./support/google-support.js";

const actions = async (rig: GoogleRig): Promise<string[]> =>
    (await allSecurity(rig.repos.auditLogRepository))
        .map((record) => record.entry.action)
        .filter((action) => action !== "auth.email_verified");

const users = (rig: GoogleRig) => rig.repos.userRepository.list({ page: 1, limit: 100, sortBy: "email", order: "asc" });

const subjects = (rig: GoogleRig) => rig.mailer.sent.map((message) => message.subject);

void test("N95 R11, R12, R10: un Gmail nuevo crea la cuenta confirmada sin contraseña y después solo entra", () =>
    withGoogleRig(async (rig) => {
        const first = await rig.enter({ email: "Ana@gmail.com", name: "Ana López", sub: "s-ana" });
        assert.equal(first.outcome, "resultado=ok&nuevo=1");
        const user = await rig.repos.userRepository.findByGoogleSubject("s-ana");
        assert.ok(user);
        assert.equal(user.email.toString(), "ana@gmail.com");
        assert.equal(user.name, "Ana López");
        assert.equal(user.role, "MEMBER");
        assert.equal(user.passwordHash, null);
        assert.ok(user.emailVerifiedAt);
        assert.equal(user.google?.email, "ana@gmail.com");
        assert.deepEqual(subjects(rig), []);
        const access = await rig.accessFrom(first.refresh);
        assert.equal((await rig.call("GET", "/auth/me", undefined, access)).status, 200);

        const again = await rig.enter({ email: "otro-correo@gmail.com", sub: "s-ana" });
        assert.equal(again.outcome, "resultado=ok");
        assert.ok(again.refresh);
        assert.equal((await users(rig)).total, 1);
        assert.deepEqual(await actions(rig), ["auth.register_succeeded", "auth.login_succeeded"]);
    }));

void test("N95 R11, R12: sin autoridad de Google el correo queda por confirmar y el nombre se deriva y recorta", () =>
    withGoogleRig(async (rig) => {
        assert.equal(
            (await rig.enter({ email: "beto@empresa.test", name: "  ", sub: "s-1" })).outcome,
            "resultado=ok&nuevo=1",
        );
        const beto = await rig.repos.userRepository.findByEmail("beto@empresa.test");
        assert.equal(beto?.name, "beto");
        assert.equal(beto.emailVerifiedAt, null);
        assert.equal(subjects(rig).length, 1);
        assert.match(subjects(rig)[0], /Confirma tu correo/);

        await rig.enter({ email: "carla@empresa.test", name: "x".repeat(150), hd: "empresa.test", sub: "s-2" });
        const carla = await rig.repos.userRepository.findByEmail("carla@empresa.test");
        assert.equal(carla?.name.length, 100);
        assert.ok(carla.emailVerifiedAt);
    }));

void test("N95 R13, R21, R27: con correo confirmado y autoridad se vincula, se avisa y la contraseña sigue valiendo", () =>
    withGoogleRig(async (rig) => {
        const owner = await rig.addAccount("dueno@gmail.com");
        const entry = await rig.enter({ email: "dueno@gmail.com", sub: "s-d" });
        assert.equal(entry.outcome, "resultado=ok");
        assert.ok(entry.refresh);
        const stored = await rig.repos.userRepository.findById(owner.id);
        assert.equal(stored?.google?.subject, "s-d");
        assert.equal(stored.passwordHash, owner.passwordHash);
        assert.equal(subjects(rig).length, 1);
        assert.match(subjects(rig)[0], /Vinculaste Google/);
        assert.equal((await rig.login("dueno@gmail.com")).status, 200);
        assert.deepEqual(await actions(rig), ["auth.google_linked", "auth.login_succeeded", "auth.login_succeeded"]);
    }));

void test("N95 R13, R14, R6, R27: lo que no se puede vincular se rechaza sin sesión ni cambios", () =>
    withGoogleRig(async (rig) => {
        const unconfirmed = await rig.addAccount("sin-confirmar@gmail.com", { verified: false });
        const foreign = await rig.addAccount("ajena@empresa.test");
        const linked = await rig.addAccount("vinculada@gmail.com", { google: "s-original" });
        const attempts = [
            [{ email: "sin-confirmar@gmail.com", sub: "s-a" }, "cuenta_existente"],
            [{ email: "ajena@empresa.test", sub: "s-b" }, "cuenta_existente"],
            [{ email: "vinculada@gmail.com", sub: "s-c" }, "cuenta_ya_vinculada"],
            [{ email: "nadie@gmail.com", sub: "s-d", verified: false }, "correo_no_verificado"],
        ] as const;
        for (const [choice, code] of attempts) {
            const entry = await rig.enter(choice);
            assert.equal(entry.outcome, `error=${code}`);
            assert.equal(entry.refresh, undefined);
        }
        for (const user of [unconfirmed, foreign, linked]) {
            assert.deepEqual((await rig.repos.userRepository.findById(user.id))?.google, user.google);
        }
        assert.equal((await users(rig)).total, 3);
        assert.deepEqual(subjects(rig), []);
        assert.deepEqual(await actions(rig), Array<string>(4).fill("auth.google_rejected"));
        const audit = JSON.stringify(await allSecurity(rig.repos.auditLogRepository));
        assert.ok(!audit.includes("s-original") && !audit.includes("sin-confirmar@gmail.com"));
    }));

void test("N95 R15: dos retornos a la vez de la misma identidad dejan una sola cuenta y las dos sesiones", () =>
    withGoogleRig(async (rig) => {
        const flows = await Promise.all([startGoogleFlow(rig.app.baseURL), startGoogleFlow(rig.app.baseURL)]);
        const callbacks = await Promise.all(flows.map((flow) => consent(flow.authorizationUrl, { sub: "s-doble" })));
        const responses = await Promise.all(
            callbacks.map((callback, index) => returnFromGoogle(rig.app.baseURL, callback, flows[index].flowCookie)),
        );
        for (const response of responses) {
            assert.ok(outcomeOf(response).startsWith("resultado=ok"));
            assert.ok(cookieNamed(response, "zx_refresh"));
        }
        assert.equal((await users(rig)).total, 1);
    }));
