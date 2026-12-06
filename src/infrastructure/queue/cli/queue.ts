import { runQueueCli } from "./queue-cli.js";

process.exitCode = await runQueueCli(process.argv.slice(2), process.env, {
    out: (line) => {
        console.log(line);
    },
    err: (line) => {
        console.error(line);
    },
});
