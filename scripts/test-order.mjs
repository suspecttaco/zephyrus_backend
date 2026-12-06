import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const files = readdirSync(join(root, "tests"))
    .filter((name) => name.endsWith(".test.ts"))
    .sort()
    .map((name) => join("tests", name));

function run(label, args) {
    const result = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-timeout=300000", ...args], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
    });
    const tests = /^ℹ tests (\d+)/m.exec(result.stdout)?.[1];
    const failed = /^ℹ fail (\d+)/m.exec(result.stdout)?.[1];
    console.log(`${label}: exit ${String(result.status)}, tests ${String(tests)}, fail ${String(failed)}`);
    if (result.status !== 0)
        console.log(
            result.stdout
                .split("\n")
                .filter((line) => line.startsWith("✖"))
                .join("\n"),
        );
    return { status: result.status, tests: Number(tests) };
}

// Misma capa unit en el orden normal (concurrente) y en orden inverso y serial: el recuento y el resultado deben coincidir.
const forward = run("orden normal", files);
const reversed = run("orden inverso, serial", ["--test-concurrency=1", ...[...files].reverse()]);
if (forward.status !== 0 || reversed.status !== 0 || forward.tests !== reversed.tests) {
    console.error("la capa unit depende del orden o del paralelismo");
    process.exit(1);
}
console.log(`ok: ${String(reversed.tests)} pruebas en ambos ordenes`);
