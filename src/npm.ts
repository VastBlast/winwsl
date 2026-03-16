import { spawn } from "node:child_process";

import {
    INSTALL_COMMAND_NAMES,
    STATEFUL_NPM_COMMAND_NAMES,
} from "./constants.js";
import { hasErrorCode } from "./helpers.js";
import type { Logger } from "./logger.js";

export type PostNpmStateAction = "ignore" | "stale" | "sync";

function getNpmInvocation(args: string[]): { args: string[]; command: string } {
    const npmExecPath = process.env.npm_execpath;

    if (typeof npmExecPath === "string" && npmExecPath.length > 0) {
        return {
            args: [npmExecPath, ...args],
            command: process.execPath,
        };
    }

    return {
        args,
        command: process.platform === "win32" ? "npm.cmd" : "npm",
    };
}

export function isInstallLikeCommand(args: string[]): boolean {
    const [firstArg] = args;
    return firstArg !== undefined && INSTALL_COMMAND_NAMES.has(firstArg);
}

function isStatefulNpmCommand(args: readonly string[]): boolean {
    const [firstArg] = args;
    return firstArg !== undefined && STATEFUL_NPM_COMMAND_NAMES.has(firstArg);
}

function parseBooleanFlagValue(value: string): boolean | null {
    const normalizedValue = value.trim().toLowerCase();

    if (
        normalizedValue === "" ||
        normalizedValue === "true" ||
        normalizedValue === "1"
    ) {
        return true;
    }

    if (normalizedValue === "false" || normalizedValue === "0") {
        return false;
    }

    return null;
}

function readBooleanFlag(
    args: readonly string[],
    index: number,
    longName: string,
    shortName?: string,
): { consumedArgs: number; value: boolean | null } {
    const argument = args[index];

    if (argument === undefined) {
        return { consumedArgs: 0, value: null };
    }

    if (argument === `--${longName}` || argument === shortName) {
        const nextArgument = args[index + 1];
        const nextValue =
            nextArgument !== undefined && !nextArgument.startsWith("-")
                ? parseBooleanFlagValue(nextArgument)
                : null;

        if (nextValue !== null) {
            return {
                consumedArgs: 2,
                value: nextValue,
            };
        }

        return { consumedArgs: 1, value: true };
    }

    if (argument === `--no-${longName}`) {
        return { consumedArgs: 1, value: false };
    }

    if (argument.startsWith(`--${longName}=`)) {
        return {
            consumedArgs: 1,
            value: parseBooleanFlagValue(
                argument.slice(longName.length + 3),
            ),
        };
    }

    if (
        shortName !== undefined &&
        argument.startsWith(`${shortName}=`)
    ) {
        return {
            consumedArgs: 1,
            value: parseBooleanFlagValue(
                argument.slice(shortName.length + 1),
            ),
        };
    }

    return { consumedArgs: 0, value: null };
}

function readStringFlag(
    args: readonly string[],
    index: number,
    longName: string,
): { consumedArgs: number; value: string | null } {
    const argument = args[index];

    if (argument === undefined) {
        return { consumedArgs: 0, value: null };
    }

    if (argument === `--${longName}`) {
        const nextArgument = args[index + 1];

        if (
            nextArgument !== undefined &&
            !nextArgument.startsWith("-")
        ) {
            return { consumedArgs: 2, value: nextArgument };
        }

        return { consumedArgs: 1, value: null };
    }

    if (argument.startsWith(`--${longName}=`)) {
        return {
            consumedArgs: 1,
            value: argument.slice(longName.length + 3),
        };
    }

    return { consumedArgs: 0, value: null };
}

function hasFilteredInstallShape(args: readonly string[]): boolean {
    for (let index = 1; index < args.length; index += 1) {
        const packageLockOnlyFlag = readBooleanFlag(
            args,
            index,
            "package-lock-only",
        );

        if (packageLockOnlyFlag.consumedArgs > 0) {
            index += packageLockOnlyFlag.consumedArgs - 1;

            if (packageLockOnlyFlag.value === true) {
                return true;
            }

            continue;
        }

        const productionFlag =
            readBooleanFlag(args, index, "production", "--prod");

        if (productionFlag.consumedArgs > 0) {
            index += productionFlag.consumedArgs - 1;

            if (productionFlag.value === true) {
                return true;
            }

            continue;
        }

        const ignoreScriptsFlag = readBooleanFlag(
            args,
            index,
            "ignore-scripts",
        );

        if (ignoreScriptsFlag.consumedArgs > 0) {
            index += ignoreScriptsFlag.consumedArgs - 1;

            if (ignoreScriptsFlag.value === true) {
                return true;
            }

            continue;
        }

        const noSaveFlag = readBooleanFlag(args, index, "save");

        if (noSaveFlag.consumedArgs > 0) {
            index += noSaveFlag.consumedArgs - 1;

            if (noSaveFlag.value === false) {
                return true;
            }

            continue;
        }

        const omitFlag = readStringFlag(args, index, "omit");

        if (omitFlag.consumedArgs > 0) {
            index += omitFlag.consumedArgs - 1;

            if (
                omitFlag.value !== null &&
                omitFlag.value.trim().length > 0
            ) {
                return true;
            }

            continue;
        }

        const onlyFlag = readStringFlag(args, index, "only");

        if (onlyFlag.consumedArgs > 0) {
            index += onlyFlag.consumedArgs - 1;

            if (
                onlyFlag.value !== null &&
                onlyFlag.value.trim().length > 0
            ) {
                return true;
            }
        }
    }

    return false;
}

function isDryRun(args: readonly string[]): boolean {
    for (let index = 1; index < args.length; index += 1) {
        const dryRunFlag = readBooleanFlag(args, index, "dry-run");

        if (dryRunFlag.consumedArgs === 0) {
            continue;
        }

        index += dryRunFlag.consumedArgs - 1;

        if (dryRunFlag.value === true) {
            return true;
        }
    }

    return false;
}

export function getPostNpmStateAction(args: string[]): PostNpmStateAction {
    if (!isStatefulNpmCommand(args)) {
        return "ignore";
    }

    if (isDryRun(args)) {
        return "ignore";
    }

    return hasFilteredInstallShape(args) ? "stale" : "sync";
}

export async function runNpm(
    args: string[],
    logger: Logger,
): Promise<number> {
    if (args[0] === "run" && args[1] === "winwsl") {
        throw new Error("Refusing to forward to `npm run winwsl` recursively.");
    }

    const invocation = getNpmInvocation(args);

    logger.verbose(
        `Forwarding to ${invocation.command} ${invocation.args.join(" ")}.`,
    );

    return await new Promise<number>((resolve, reject) => {
        const child = spawn(invocation.command, invocation.args, {
            env: process.env,
            stdio: "inherit",
        });

        child.on("error", (error) => {
            if (hasErrorCode(error, "ENOENT")) {
                reject(
                    new Error(
                        "npm was not found in PATH, so winwsl cannot forward the npm command.",
                    ),
                );
                return;
            }

            reject(error);
        });

        child.on("exit", (code, signal) => {
            if (signal !== null) {
                reject(new Error(`npm exited because of signal ${signal}.`));
                return;
            }

            resolve(code ?? 1);
        });
    });
}
