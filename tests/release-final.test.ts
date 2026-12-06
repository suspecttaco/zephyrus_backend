import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (relative: string): string => readFileSync(new URL(relative, root), "utf8");

void test("la version 1.0.0 coincide en package.json y en las dos entradas de package-lock.json", () => {
    const manifest = JSON.parse(read("package.json")) as { version: string };
    const lock = JSON.parse(read("package-lock.json")) as {
        version: string;
        packages: Record<string, { version: string }>;
    };
    assert.deepEqual([manifest.version, lock.version, lock.packages[""].version], ["1.0.0", "1.0.0", "1.0.0"]);
});

const reportJson = new URL("perf/reports/k6/final.json", root);
const reportMarkdown = new URL("perf/reports/k6/final.md", root);

void test("el reporte k6 final existe y todos sus umbrales figuran aprobados", () => {
    assert.ok(existsSync(reportJson), "falta perf/reports/k6/final.json");
    const report = JSON.parse(readFileSync(reportJson, "utf8")) as {
        label: string;
        k6Version: string;
        thresholds: { metric: string; threshold: string; passed: boolean }[];
    };
    assert.equal(report.label, "final");
    assert.match(report.k6Version, /^k6 v\d/);
    const pairs = report.thresholds.map((t) => `${t.metric} ${t.threshold}`);
    for (const expected of [
        "http_req_duration p(95)<200",
        "http_req_failed rate<0.01",
        "cache_hit_ratio value>=0.8",
        "http_5xx{scenario:spike} count==0",
        "pg_pool_within_max rate==1",
    ]) {
        assert.ok(pairs.includes(expected), `falta el umbral ${expected}`);
    }
    for (const threshold of report.thresholds) {
        assert.equal(threshold.passed, true, `${threshold.metric} ${threshold.threshold}`);
    }
});

void test("el reporte k6 final no contiene tokens, contrasenas ni correos", () => {
    for (const file of [reportJson, reportMarkdown]) {
        assert.ok(existsSync(file), `falta ${file.pathname}`);
        const text = readFileSync(file, "utf8");
        assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{5,}\./);
        assert.doesNotMatch(text, /password|contrase|@[a-z0-9-]+\.[a-z]{2,}/i);
        assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    }
});

void test("el Markdown final lista los umbrales de la carga sostenida y del pico", () => {
    assert.ok(existsSync(reportMarkdown), "falta perf/reports/k6/final.md");
    const markdown = readFileSync(reportMarkdown, "utf8");
    assert.match(markdown, /## Umbrales/);
    assert.match(markdown, /\| http_req_duration \| `p\(95\)<200` \| aprobado \|/);
    assert.match(markdown, /\| http_req_failed \| `rate<0\.01` \| aprobado \|/);
    assert.match(markdown, /\| cache_hit_ratio \| `value>=0\.8` \| aprobado \|/);
    assert.match(markdown, /\| http_5xx\{scenario:spike\} \| `count==0` \| aprobado \|/);
    assert.doesNotMatch(markdown, /\| fallido \|/);
});

void test("la guia de entrega ya no deja pendiente el release", () => {
    const guide = read("docs/entrega.md");
    const pending = /## Pendiente de documentar\n([\s\S]*)$/.exec(guide)?.[1] ?? "";
    assert.doesNotMatch(pending, /release|N30/i);
    assert.match(guide, /1\.0\.0/);
});
