import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { STATE_MARKER_NAME } from "./constants.js";
import { isMissingPathError, isPlainObject } from "./helpers.js";
import type {
    EnvName,
    ManagedTreeSyncStatus,
    ProjectFingerprint,
    ProjectContext,
} from "./types.js";

const STATE_VERSION = 1;

interface ManagedTreeState {
    env: EnvName;
    installInputsHash: string;
    lockfileHash: string;
    version: number;
}

function getStatePath(dirPath: string): string {
    return path.join(dirPath, STATE_MARKER_NAME);
}

function isManagedTreeState(value: unknown): value is ManagedTreeState {
    if (!isPlainObject(value)) {
        return false;
    }

    return (
        value.version === STATE_VERSION &&
        (value.env === "win" || value.env === "wsl") &&
        typeof value.installInputsHash === "string" &&
        typeof value.lockfileHash === "string"
    );
}

async function readManagedTreeState(
    dirPath: string,
): Promise<ManagedTreeState | null> {
    try {
        const rawValue = await readFile(getStatePath(dirPath), "utf8");
        const parsedValue: unknown = JSON.parse(rawValue);

        return isManagedTreeState(parsedValue) ? parsedValue : null;
    } catch (error) {
        if (
            isMissingPathError(error) ||
            error instanceof SyntaxError
        ) {
            return null;
        }

        throw error;
    }
}

export async function writeManagedTreeState(
    dirPath: string,
    envName: EnvName,
    project: ProjectContext,
): Promise<void> {
    await writeManagedTreeStateSnapshot(dirPath, envName, project.fingerprint);
}

export async function writeManagedTreeStateSnapshot(
    dirPath: string,
    envName: EnvName,
    fingerprint: ProjectFingerprint,
): Promise<void> {
    const state: ManagedTreeState = {
        env: envName,
        installInputsHash: fingerprint.installInputsHash,
        lockfileHash: fingerprint.lockfileHash,
        version: STATE_VERSION,
    };

    await mkdir(dirPath, { recursive: true });
    await writeFile(
        getStatePath(dirPath),
        `${JSON.stringify(state, null, 2)}\n`,
        "utf8",
    );
}

export async function clearManagedTreeState(dirPath: string): Promise<void> {
    try {
        await rm(getStatePath(dirPath), { force: true });
    } catch (error) {
        if (!isMissingPathError(error)) {
            throw error;
        }
    }
}

export async function getManagedTreeSyncStatus(
    dirPath: string,
    expectedEnv: EnvName,
    project: ProjectContext,
): Promise<ManagedTreeSyncStatus> {
    const state = await readManagedTreeState(dirPath);

    if (state === null || state.env !== expectedEnv) {
        return "unknown";
    }

    return state.installInputsHash === project.fingerprint.installInputsHash &&
        state.lockfileHash === project.fingerprint.lockfileHash
        ? "current"
        : "stale";
}
