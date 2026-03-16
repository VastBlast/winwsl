import { readFile } from "node:fs/promises";
import path from "node:path";

import {
    isMissingPathError,
    isPlainObject,
    readNonEmptyString,
} from "./helpers.js";

async function readJsonObject(
    filePath: string,
    label: string,
): Promise<Record<string, unknown>> {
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

export async function validateProjectRoot(rootDir: string): Promise<void> {
    const packageJsonPath = path.join(rootDir, "package.json");
    const packageLockPath = path.join(rootDir, "package-lock.json");

    const [packageJson, packageLock] = await Promise.all([
        readJsonObject(packageJsonPath, "package.json"),
        readJsonObject(packageLockPath, "package-lock.json"),
    ]);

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

    const packageEntries = isPlainObject(packageLock.packages)
        ? packageLock.packages
        : null;
    const rootPackage = packageEntries?.[""];

    if (rootPackage !== undefined && !isPlainObject(rootPackage)) {
        throw new Error(
            "package-lock.json has an invalid root entry in packages[\"\"].",
        );
    }

    if (isPlainObject(rootPackage)) {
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
}
