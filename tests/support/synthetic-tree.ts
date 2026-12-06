import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface SyntheticTree {
    root: string;
    dispose(): void;
}

// Árbol de pruebas mínimo en un directorio temporal: las guardias de capas se prueban con mutaciones sin tocar el repo.
export function syntheticTree(files: Record<string, string>): SyntheticTree {
    const root = mkdtempSync(join(tmpdir(), "layers-"));
    for (const [path, content] of Object.entries(files)) {
        const full = join(root, "tests", path);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
    }
    return {
        root,
        dispose: () => {
            rmSync(root, { recursive: true, force: true });
        },
    };
}
