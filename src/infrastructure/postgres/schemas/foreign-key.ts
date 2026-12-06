import type { EntitySchemaOptions } from "typeorm";

type EntitySchemaForeignKeyOptions = NonNullable<EntitySchemaOptions<unknown>["foreignKeys"]>[number];

export function restrictForeignKey(name: string, column: string, target: string): EntitySchemaForeignKeyOptions {
    return {
        name,
        target,
        columnNames: [column],
        referencedColumnNames: ["id"],
        onDelete: "RESTRICT",
        onUpdate: "NO ACTION",
    };
}
