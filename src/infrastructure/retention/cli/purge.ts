import { runDataPurgeCli } from "./purge-cli.js";

process.exitCode = await runDataPurgeCli(process.argv.slice(2), process.env, {
    out: (line) => {
        console.log(line);
    },
    err: (line) => {
        console.error(line);
    },
});
