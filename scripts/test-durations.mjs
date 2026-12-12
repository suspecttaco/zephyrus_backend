#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename, relative } from "node:path";

const TOP = 10;

export function parseJunit(xml) {
    const tests = [];
    for (const match of xml.matchAll(/<testcase\b([^>]*?)\/?>/g)) {
        const attributes = Object.fromEntries(
            [...match[1].matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]),
        );
        if (attributes.file === undefined || attributes.time === undefined) continue;
        tests.push({
            file: attributes.file,
            name: decodeEntities(attributes.name ?? ""),
            seconds: Number(attributes.time),
        });
    }
    return tests;
}

function decodeEntities(text) {
    return text
        .replaceAll("&quot;", '"')
        .replaceAll("&apos;", "'")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&");
}

export function summarize(tests, root = process.cwd()) {
    const files = new Map();
    for (const entry of tests) {
        const key = relative(root, entry.file);
        const current = files.get(key) ?? { file: key, seconds: 0, tests: 0 };
        current.seconds += entry.seconds;
        current.tests += 1;
        files.set(key, current);
    }
    const byFile = [...files.values()].sort((a, b) => b.seconds - a.seconds);
    const slowestTests = [...tests]
        .sort((a, b) => b.seconds - a.seconds)
        .slice(0, TOP)
        .map((entry) => ({ file: relative(root, entry.file), name: entry.name, seconds: entry.seconds }));
    return {
        tests: tests.length,
        files: byFile.length,
        totalSeconds: byFile.reduce((sum, entry) => sum + entry.seconds, 0),
        slowestFiles: byFile.slice(0, TOP),
        slowestTests,
        byFile,
    };
}

function format(summary, label) {
    const lines = [
        `${label}: ${String(summary.tests)} pruebas en ${String(summary.files)} archivos; suma de duraciones ${summary.totalSeconds.toFixed(1)} s`,
        "Diez archivos mas lentos:",
        ...summary.slowestFiles.map(
            (entry) =>
                `  ${entry.seconds.toFixed(1).padStart(8)} s  ${String(entry.tests).padStart(4)} pruebas  ${entry.file}`,
        ),
        "Diez pruebas mas lentas:",
        ...summary.slowestTests.map(
            (entry) =>
                `  ${entry.seconds.toFixed(1).padStart(8)} s  ${basename(entry.file)}: ${entry.name.slice(0, 100)}`,
        ),
    ];
    return lines.join("\n");
}

function main(argv) {
    const json = argv.includes("--json");
    const reports = argv.filter((argument) => !argument.startsWith("--"));
    if (reports.length === 0) {
        console.error("uso: node scripts/test-durations.mjs [--json] <reporte-junit.xml>...");
        return 2;
    }
    for (const report of reports) {
        const summary = summarize(parseJunit(readFileSync(report, "utf8")));
        console.log(json ? JSON.stringify(summary, null, 2) : format(summary, basename(report)));
    }
    return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = main(process.argv.slice(2));
