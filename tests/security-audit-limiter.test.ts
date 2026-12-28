import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SECURITY_AUDIT_LIMITS, SecurityAuditLimiter } from "../src/application/security-audit-limiter.js";
import type { AdmissionScope } from "../src/application/security-audit-limiter.js";

function clocked() {
    let now = Date.UTC(2026, 10, 22, 12, 0, 0);
    return {
        clock: () => new Date(now),
        advance: (ms: number) => {
            now += ms;
        },
    };
}

const scope = (overrides: Partial<AdmissionScope> = {}): AdmissionScope => ({
    action: "auth.login_failed",
    ip: "10.0.0.1",
    principal: "p1",
    resource: null,
    ...overrides,
});

void test("R10: los topes por defecto son 5, 30 y 300 por ventana de 60 s", () => {
    assert.deepEqual(DEFAULT_SECURITY_AUDIT_LIMITS, {
        windowSeconds: 60,
        perKey: 5,
        perIp: 30,
        global: 300,
        maxKeys: 10_000,
        noisePerDay: 2000,
    });
});

void test("R10: la sexta de una misma clave se suprime con un unico marcador burst_key", () => {
    const { clock } = clocked();
    const limiter = new SecurityAuditLimiter(undefined, clock);
    for (let i = 0; i < 5; i += 1) assert.deepEqual(limiter.admit(scope()), { kind: "admit" });
    assert.deepEqual(limiter.admit(scope()), { kind: "suppress", marker: "burst_key" });
    assert.deepEqual(limiter.admit(scope()), { kind: "suppress", marker: null });
    assert.deepEqual(limiter.admit(scope({ principal: "p2" })), { kind: "admit" });
});

void test("R10: el tope por IP suprime con marcador burst_ip una sola vez", () => {
    const { clock } = clocked();
    const limiter = new SecurityAuditLimiter(undefined, clock);
    for (let i = 0; i < 30; i += 1) assert.equal(limiter.admit(scope({ principal: `p${String(i)}` })).kind, "admit");
    assert.deepEqual(limiter.admit(scope({ principal: "otra" })), { kind: "suppress", marker: "burst_ip" });
    assert.deepEqual(limiter.admit(scope({ principal: "otra-mas" })), { kind: "suppress", marker: null });
    assert.deepEqual(limiter.admit(scope({ ip: "10.0.0.2" })), { kind: "admit" });
});

void test("R10: el tope global agota la escritura, cuenta los marcadores y avisa una vez por ventana", () => {
    const { clock } = clocked();
    const limiter = new SecurityAuditLimiter({ ...DEFAULT_SECURITY_AUDIT_LIMITS, global: 7 }, clock);
    for (let i = 0; i < 5; i += 1) limiter.admit(scope({ ip: `1.1.1.${String(i)}` }));
    assert.deepEqual(limiter.admit(scope({ ip: "1.1.1.0" })), { kind: "admit" });
    assert.equal(limiter.admit(scope({ ip: "1.1.1.0" })).kind, "admit");
    assert.deepEqual(limiter.admit(scope({ ip: "9.9.9.9" })), { kind: "drop", firstInWindow: true });
    assert.deepEqual(limiter.admit(scope({ ip: "9.9.9.9" })), { kind: "drop", firstInWindow: false });
});

void test("R10: un marcador sin cupo global no se emite", () => {
    const { clock } = clocked();
    const limiter = new SecurityAuditLimiter({ ...DEFAULT_SECURITY_AUDIT_LIMITS, global: 5 }, clock);
    for (let i = 0; i < 5; i += 1) limiter.admit(scope());
    assert.deepEqual(limiter.admit(scope()), { kind: "drop", firstInWindow: true });
});

void test("R10: la ventana vencida reinicia todos los contadores y marcadores", () => {
    const { clock, advance } = clocked();
    const limiter = new SecurityAuditLimiter(undefined, clock);
    for (let i = 0; i < 6; i += 1) limiter.admit(scope());
    advance(60_000);
    assert.deepEqual(limiter.admit(scope()), { kind: "admit" });
    for (let i = 0; i < 4; i += 1) limiter.admit(scope());
    assert.deepEqual(limiter.admit(scope()), { kind: "suppress", marker: "burst_key" });
});

void test("R10: el tamano del estado esta acotado con 50 000 claves distintas", () => {
    const { clock } = clocked();
    const limiter = new SecurityAuditLimiter(
        { ...DEFAULT_SECURITY_AUDIT_LIMITS, global: 1_000_000, perIp: 1_000_000 },
        clock,
    );
    let admitted = 0;
    for (let i = 0; i < 50_000; i += 1) {
        if (limiter.admit(scope({ principal: `p${String(i)}` })).kind === "admit") admitted += 1;
    }
    assert.ok(admitted <= DEFAULT_SECURITY_AUDIT_LIMITS.maxKeys, String(admitted));
    const sizes = limiter as unknown as { keys: Map<string, number>; ips: Map<string, number> };
    assert.ok(sizes.keys.size <= DEFAULT_SECURITY_AUDIT_LIMITS.maxKeys);
});

void test("R10: con los topes por defecto 50 000 claves distintas escriben como maximo 300 filas", () => {
    const { clock } = clocked();
    const limiter = new SecurityAuditLimiter(undefined, clock);
    let rows = 0;
    for (let i = 0; i < 50_000; i += 1) {
        const verdict = limiter.admit(scope({ ip: `10.${String(i % 250)}.0.1`, principal: `p${String(i)}` }));
        if (verdict.kind === "admit" || (verdict.kind === "suppress" && verdict.marker !== null)) rows += 1;
    }
    assert.ok(rows <= 300, String(rows));
});

void test("R10: admit es sincrono y no hace E/S", () => {
    const { clock } = clocked();
    const limiter = new SecurityAuditLimiter(undefined, clock);
    const verdict = limiter.admit(scope());
    assert.ok(!(verdict instanceof Promise));
});

void test("N99 R10: el ruido se corta al agotar el cupo diario sin frenar las demás acciones", () => {
    const { clock, advance } = clocked();
    const limiter = new SecurityAuditLimiter({ ...DEFAULT_SECURITY_AUDIT_LIMITS, noisePerDay: 3 }, clock);
    for (let i = 0; i < 3; i += 1) {
        assert.deepEqual(limiter.admit(scope({ principal: `p${String(i)}` })), { kind: "admit" });
        advance(60_000);
    }
    assert.deepEqual(limiter.admit(scope({ principal: "x" })), { kind: "drop", firstInWindow: true });
    assert.deepEqual(limiter.admit(scope({ action: "access.denied" })), { kind: "drop", firstInWindow: false });
    assert.deepEqual(limiter.admit(scope({ action: "auth.login_succeeded" })), { kind: "admit" });
    advance(86_400_000);
    assert.deepEqual(limiter.admit(scope()), { kind: "admit" });
});

void test("N99 R10: el marcador de supresión cuenta como ruido y no sale con el cupo agotado", () => {
    const { clock } = clocked();
    const config = { ...DEFAULT_SECURITY_AUDIT_LIMITS, perKey: 1, noisePerDay: 1 };
    const limiter = new SecurityAuditLimiter(config, clock);
    const attempt = scope({ action: "auth.password_reset_requested" });
    assert.deepEqual(limiter.admit(attempt), { kind: "admit" });
    assert.deepEqual(limiter.admit(attempt), { kind: "suppress", marker: "burst_key" });
    const other = scope({ action: "auth.password_reset_requested", principal: "p2" });
    assert.deepEqual(limiter.admit(other), { kind: "admit" });
    assert.deepEqual(limiter.admit(other), { kind: "suppress", marker: null });
});
