#!/usr/bin/env node

import { createRequire } from "node:module";

import { formatError, createLogger } from "./logger.js";
import { switchNodeModules } from "./node-modules.js";
import { isInstallLikeCommand, runNpm } from "./npm.js";
import { validateProjectRoot } from "./project.js";

interface ParsedArgs {
    forwardedArgs: string[];
    showHelp: boolean;
    showVersion: boolean;
    verbose: boolean;
}

function parseCliArgs(argv: string[]): ParsedArgs {
    const forwardedArgs: string[] = [];
    let showHelp = false;
    let showVersion = false;
    let verbose = false;
    let stopParsing = false;

    for (const argument of argv) {
        if (stopParsing) {
            forwardedArgs.push(argument);
            continue;
        }

        if (argument === "--") {
            stopParsing = true;
            continue;
        }

        if (argument === "-h" || argument === "--help") {
            showHelp = true;
            continue;
        }

        if (argument === "-v" || argument === "--verbose") {
            verbose = true;
            continue;
        }

        if (argument === "--version") {
            showVersion = true;
            continue;
        }

        forwardedArgs.push(argument);
    }

    return {
        forwardedArgs,
        showHelp,
        showVersion,
        verbose,
    };
}

function renderHelp(): string {
    return [
        "Usage:",
        "  winwsl [--verbose] [npm args...]",
        "",
        "Options:",
        "  -v, --verbose  Show swap and restore diagnostics.",
        "  -h, --help     Show this help text.",
        "  --version      Show the installed winwsl version.",
        "",
        "Notes:",
        "  winwsl only runs inside a directory that contains a valid package.json and package-lock.json.",
        "  Use `--` before npm flags that would otherwise be consumed by winwsl itself.",
        "  Example: winwsl -- --version",
    ].join("\n");
}

function getVersion(): string {
    const require = createRequire(import.meta.url);
    const packageJson = require("../package.json") as { version?: unknown };

    return typeof packageJson.version === "string"
        ? packageJson.version
        : "0.0.0";
}

async function main(): Promise<number> {
    const parsedArgs = parseCliArgs(process.argv.slice(2));

    if (parsedArgs.showHelp) {
        console.log(renderHelp());
        return 0;
    }

    if (parsedArgs.showVersion) {
        console.log(getVersion());
        return 0;
    }

    const logger = createLogger(parsedArgs.verbose);
    const rootDir = process.cwd();

    await validateProjectRoot(rootDir);

    const switchResult = await switchNodeModules(rootDir, logger);

    if (
        switchResult.needsInstall &&
        !isInstallLikeCommand(parsedArgs.forwardedArgs)
    ) {
        logger.verbose(
            `No ${switchResult.currentEnv} dependencies are available, so npm install will be run first.`,
        );

        const installExitCode = await runNpm(["install"], logger);

        if (installExitCode !== 0) {
            return installExitCode;
        }
    }

    if (parsedArgs.forwardedArgs.length === 0) {
        return 0;
    }

    return await runNpm(parsedArgs.forwardedArgs, logger);
}

try {
    const exitCode = await main();
    process.exitCode = exitCode;
} catch (error) {
    createLogger(false).error(formatError(error));
    process.exitCode = 1;
}
