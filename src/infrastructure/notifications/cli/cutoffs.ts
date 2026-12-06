import { runCutoffsCli } from "./cutoffs-cli.js";

process.exitCode = await runCutoffsCli(process.env, {
    out: (line) => {
        console.log(line);
    },
    err: (line) => {
        console.error(line);
    },
});
