import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
    isMissingPathError,
    isPlainObject,
    readNonEmptyString,
} from "./helpers.js";
import type { ProjectContext } from "./types.js";

const INSTALL_RELEVANT_PACKAGE_JSON_KEYS = [
    "bundleDependencies",
    "bundledDependencies",
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "overrides",
    "peerDependencies",
    "peerDependenciesMeta",
    "workspaces",
] as const;

type JsonObject = Record<string, unknown>;

async function readJsonObject(
    filePath: string,
    label: string,
): Promise<JsonObject> {
    let rawValue: string;

    try {
        rawValue = await readFile(filePath, "utf8");
    } catch (error) {
        if (isMissingPathError(error)) {
            throw new Error(
                `winwsl requires ${label} in ${path.dirname(filePath)}.`,
            );
        }

        throw error;
    }

    let parsedValue: unknown;

    try {
        parsedValue = JSON.parse(rawValue);
    } catch {
        throw new Error(`${label} is not valid JSON.`);
    }

    if (!isPlainObject(parsedValue)) {
        throw new Error(`${label} must contain a JSON object.`);
    }

    return parsedValue;
}

async function readOptionalJsonObject(filePath: string): Promise<JsonObject | null> {
    let rawValue: string;

    try {
        rawValue = await readFile(filePath, "utf8");
    } catch (error) {
        if (isMissingPathError(error)) {
            return null;
        }

        throw error;
    }

    try {
        const parsedValue: unknown = JSON.parse(rawValue);
        return isPlainObject(parsedValue) ? parsedValue : null;
    } catch {
        return null;
    }
}

function normalizeForHash(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((entry) => normalizeForHash(entry));
    }

    if (!isPlainObject(value)) {
        return value;
    }

    return Object.fromEntries(
        Object.entries(value)
            .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
            .map(([key, entryValue]) => [key, normalizeForHash(entryValue)]),
    );
}

function hashJson(value: unknown): string {
    return createHash("sha256")
        .update(JSON.stringify(normalizeForHash(value)))
        .digest("hex");
}

function getInstallRelevantPackageJsonFields(packageJson: JsonObject): JsonObject {
    const installInputs: JsonObject = {};

    for (const key of INSTALL_RELEVANT_PACKAGE_JSON_KEYS) {
        const value = packageJson[key];

        if (value !== undefined) {
            installInputs[key] = value;
        }
    }

    return installInputs;
}

function getInstallRelevantLockfileData(packageLock: JsonObject): JsonObject {
    const lockfileData: JsonObject = {
        lockfileVersion: packageLock.lockfileVersion,
    };

    if (isPlainObject(packageLock.dependencies)) {
        lockfileData.dependencies = packageLock.dependencies;
    }

    if (!isPlainObject(packageLock.packages)) {
        return lockfileData;
    }

    const packages: JsonObject = {};

    for (const [packagePath, packageData] of Object.entries(packageLock.packages)) {
        if (packagePath === "") {
            continue;
        }

        if (!isPlainObject(packageData)) {
            packages[packagePath] = packageData;
            continue;
        }

        packages[packagePath] = packageData;
    }

    lockfileData.packages = packages;
    return lockfileData;
}

function isLockfileDataEffectivelyEmpty(lockfileData: JsonObject): boolean {
    const dependencies = isPlainObject(lockfileData.dependencies)
        ? Object.keys(lockfileData.dependencies)
        : [];
    const packages = isPlainObject(lockfileData.packages)
        ? Object.keys(lockfileData.packages)
        : [];

    return dependencies.length === 0 && packages.length === 0;
}

function getRootPackageLockEntry(packageLock: JsonObject): JsonObject | null {
    const packageEntries = isPlainObject(packageLock.packages)
        ? packageLock.packages
        : null;
    const rootPackage = packageEntries?.[""];

    if (rootPackage === undefined) {
        return null;
    }

    if (!isPlainObject(rootPackage)) {
        throw new Error(
            "package-lock.json has an invalid root entry in packages[\"\"].",
        );
    }

    return rootPackage;
}

function validateProjectFiles(
    packageJson: JsonObject,
    packageLock: JsonObject,
): void {
    const packageLockVersion = packageLock.lockfileVersion;

    if (
        typeof packageLockVersion !== "number" ||
        !Number.isInteger(packageLockVersion) ||
        packageLockVersion < 1
    ) {
        throw new Error(
            "package-lock.json must contain a valid integer lockfileVersion.",
        );
    }

    const hasDependencies = isPlainObject(packageLock.dependencies);
    const hasPackages = isPlainObject(packageLock.packages);

    if (!hasDependencies && !hasPackages) {
        throw new Error(
            "package-lock.json must contain either a packages object or a dependencies object.",
        );
    }

    const packageName = readNonEmptyString(packageJson, "name");
    const packageLockName = readNonEmptyString(packageLock, "name");

    if (
        packageName !== null &&
        packageLockName !== null &&
        packageName !== packageLockName
    ) {
        throw new Error(
            "package.json and package-lock.json refer to different package names.",
        );
    }

    const rootPackage = getRootPackageLockEntry(packageLock);

    if (rootPackage === null) {
        return;
    }

    const rootPackageName = readNonEmptyString(rootPackage, "name");

    if (
        packageName !== null &&
        rootPackageName !== null &&
        packageName !== rootPackageName
    ) {
        throw new Error(
            "package.json and package-lock.json packages[\"\"] refer to different package names.",
        );
    }
}

export async function loadProjectContext(rootDir: string): Promise<ProjectContext> {
    const packageJsonPath = path.join(rootDir, "package.json");
    const packageLockPath = path.join(rootDir, "package-lock.json");

    const [packageJson, packageLock] = await Promise.all([
        readJsonObject(packageJsonPath, "package.json"),
        readJsonObject(packageLockPath, "package-lock.json"),
    ]);

    validateProjectFiles(packageJson, packageLock);

    const installInputs = getInstallRelevantPackageJsonFields(packageJson);
    const installInputsHash = hashJson(installInputs);
    const lockfileData = getInstallRelevantLockfileData(packageLock);
    const rootLockfileInputs = getRootPackageLockEntry(packageLock);

    return {
        expectsEmptyInstall: isLockfileDataEffectivelyEmpty(lockfileData),
        fingerprint: {
            installInputsHash,
            lockfileHash: hashJson(lockfileData),
        },
        installInputsMatchLockfile:
            rootLockfileInputs === null ||
            installInputsHash ===
                hashJson(getInstallRelevantPackageJsonFields(rootLockfileInputs)),
        rootDir,
    };
}

export async function loadInstalledTreeLockfileHash(
    rootDir: string,
): Promise<string | null> {
    const installedLockfile = await readOptionalJsonObject(
        path.join(rootDir, "node_modules", ".package-lock.json"),
    );

    if (installedLockfile === null) {
        return null;
    }

    return hashJson(getInstallRelevantLockfileData(installedLockfile));
}
