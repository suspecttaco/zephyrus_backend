import { runRebuildCli } from "./rebuild-cli.js";

process.exitCode = await runRebuildCli(process.env, {
    out: (line) => {
        console.log(line);
    },
    err: (line) => {
        console.error(line);
    },
});
