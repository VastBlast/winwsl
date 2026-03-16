import { spawn } from "node:child_process";

import {
    INSTALL_COMMAND_NAMES,
    STATEFUL_NPM_COMMAND_NAMES,
} from "./constants.js";
import { hasErrorCode } from "./helpers.js";
import type { Logger } from "./logger.js";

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

export function shouldStampAfterNpmCommand(args: string[]): boolean {
    const [firstArg] = args;
    return firstArg !== undefined && STATEFUL_NPM_COMMAND_NAMES.has(firstArg);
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
