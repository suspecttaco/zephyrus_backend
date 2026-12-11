import { runPurgeCli } from "./purge-cli.js";

process.exitCode = await runPurgeCli(process.env, {
    out: (line) => {
        console.log(line);
    },
    err: (line) => {
        console.error(line);
    },
});
