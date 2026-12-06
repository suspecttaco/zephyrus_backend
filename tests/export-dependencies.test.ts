import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
};

function installed(name: string): { version: string; license: string; scripts?: Record<string, string> } {
    return JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")) as {
        version: string;
        license: string;
        scripts?: Record<string, string>;
    };
}

void test("R14: pdfkit y write-excel-file son dependencias de producción con versión exacta", () => {
    assert.equal(manifest.dependencies.pdfkit, "0.21.0");
    assert.equal(manifest.dependencies["write-excel-file"], "4.1.1");
    assert.equal(manifest.devDependencies["@types/pdfkit"], "0.17.7");
    assert.equal("@types/pdfkit" in manifest.dependencies, false);
});

void test("R14: licencia MIT y sin scripts de instalación", () => {
    for (const name of ["pdfkit", "write-excel-file"]) {
        const info = installed(name);
        assert.equal(info.license, "MIT", name);
        for (const script of ["preinstall", "install", "postinstall"]) {
            assert.equal(info.scripts?.[script], undefined, `${name}: ${script}`);
        }
    }
});

void test("R14: no hay otra librería de documentos", () => {
    const all = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    for (const forbidden of ["exceljs", "xlsx", "pdf-lib", "pdfmake", "read-excel-file", "pdfjs-dist"]) {
        assert.equal(all.includes(forbidden), false, forbidden);
    }
});
