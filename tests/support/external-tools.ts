import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function toolAvailable(tool: string): boolean {
    return spawnSync(tool, ["-v"], { stdio: "ignore" }).error === undefined;
}

// Las herramientas externas son una segunda opinión sobre los lectores propios; sin ellas la prueba se omite a la vista.
export function withTempFile<T>(bytes: Uint8Array, name: string, run: (path: string) => T): T {
    const dir = mkdtempSync(join(tmpdir(), "export-check-"));
    try {
        const path = join(dir, name);
        writeFileSync(path, bytes);
        return run(path);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
