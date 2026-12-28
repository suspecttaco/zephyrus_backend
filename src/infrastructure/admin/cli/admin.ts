import { runAdminCli } from "./admin-cli.js";

process.exitCode = await runAdminCli(process.argv.slice(2), process.env, {
    out: (line) => {
        console.log(line);
    },
    err: (line) => {
        console.error(line);
    },
});
