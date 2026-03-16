#!/usr/bin/env node

import { createRequire } from "node:module";

import { formatError, createLogger } from "./logger.js";
import {
    markActiveNodeModulesStateStale,
    syncActiveNodeModulesState,
    switchNodeModules,
} from "./node-modules.js";
import {
    getPostNpmStateAction,
    isInstallLikeCommand,
    runNpm,
} from "./npm.js";
import { loadProjectContext } from "./project.js";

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
    const isForwardedInstallCommand = isInstallLikeCommand(parsedArgs.forwardedArgs);
    const postNpmStateAction = getPostNpmStateAction(
        parsedArgs.forwardedArgs,
    );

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
    let project = await loadProjectContext(rootDir);
    const switchResult = await switchNodeModules(rootDir, logger, project);

    if (
        switchResult.needsInstall &&
        !isForwardedInstallCommand
    ) {
        logger.info(
            `The ${switchResult.currentEnv} dependency tree needs to be refreshed, so npm install will be run first.`,
        );

        const installExitCode = await runNpm(["install"], logger);

        if (installExitCode !== 0) {
            logger.error(`npm install exited with code ${installExitCode}.`);
            return installExitCode;
        }

        project = await loadProjectContext(rootDir);
        const syncedState = await syncActiveNodeModulesState(
            rootDir,
            switchResult.currentEnv,
            project,
        );

        if (!syncedState) {
            logger.verbose(
                `The refreshed ${switchResult.currentEnv} tree could not be proven to match the current lockfile, so saved sync state was left non-current.`,
            );
        }
    }

    if (parsedArgs.forwardedArgs.length === 0) {
        return 0;
    }

    const forwardedExitCode = await runNpm(parsedArgs.forwardedArgs, logger);

    if (forwardedExitCode !== 0) {
        logger.error(
            `npm ${parsedArgs.forwardedArgs[0]} exited with code ${forwardedExitCode}.`,
        );
        return forwardedExitCode;
    }

    if (postNpmStateAction === "ignore") {
        return forwardedExitCode;
    }

    project = await loadProjectContext(rootDir);

    if (postNpmStateAction === "stale") {
        await markActiveNodeModulesStateStale(
            rootDir,
            switchResult.currentEnv,
            project,
        );

        logger.verbose(
            `The npm command may have left ${switchResult.currentEnv} modules out of sync with the full lockfile, so saved sync state was marked non-current.`,
        );

        return forwardedExitCode;
    }

    const syncedState = await syncActiveNodeModulesState(
        rootDir,
        switchResult.currentEnv,
        project,
    );

    if (!syncedState) {
        logger.verbose(
            `The npm command changed ${switchResult.currentEnv} modules in a way that could not be proven to match the current lockfile, so saved sync state was left non-current.`,
        );
    }

    return forwardedExitCode;
}

try {
    const exitCode = await main();
    process.exitCode = exitCode;
} catch (error) {
    createLogger(false).error(formatError(error));
    process.exitCode = 1;
}
