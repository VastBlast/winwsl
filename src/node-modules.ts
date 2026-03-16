import {
    access,
    cp,
    lstat,
    mkdir,
    readFile,
    readlink,
    readdir,
    rename,
    rm,
    writeFile,
} from "node:fs/promises";
import path from "node:path";

import {
    ACTIVE_DIR_NAME,
    CP_OPTIONS,
    ENV_MARKER_NAME,
    IGNORED_EMPTY_ENTRY_NAMES,
    MOVE_FALLBACK_ERROR_CODES,
    STAGING_SUFFIX,
} from "./constants.js";
import { first, getErrorCode, isMissingPathError } from "./helpers.js";
import type { Logger } from "./logger.js";
import { detectCurrentEnv, getOppositeEnv, normalizeEnvName } from "./runtime.js";
import {
    clearManagedTreeState,
    getManagedTreeSyncStatus,
    writeManagedTreeState,
    writeManagedTreeStateSnapshot,
} from "./state.js";
import type {
    DetectedStoredEnv,
    EnvName,
    ProjectFingerprint,
    ProjectContext,
    PathKind,
    SwitchResult,
    TransferCounts,
} from "./types.js";
import { loadInstalledTreeLockfileHash } from "./project.js";

interface SwitchContext {
    activeDirPath: string;
    currentCacheDirPath: string;
    currentEnv: EnvName;
    logger: Logger;
    oppositeCacheDirPath: string;
    oppositeEnv: EnvName;
    rootDir: string;
}

function getActiveDir(rootDir: string): string {
    return path.join(rootDir, ACTIVE_DIR_NAME);
}

function getCacheDir(rootDir: string, envName: EnvName): string {
    return path.join(rootDir, `${ACTIVE_DIR_NAME}_${envName}`);
}

function getMarkerPath(dirPath: string): string {
    return path.join(dirPath, ENV_MARKER_NAME);
}

function getStagingDir(dirPath: string): string {
    return `${dirPath}${STAGING_SUFFIX}`;
}

function createManagedTreeFingerprint(
    project: ProjectContext,
    lockfileHash: string,
): ProjectFingerprint {
    return {
        installInputsHash: project.fingerprint.installInputsHash,
        lockfileHash,
    };
}

function formatPath(context: SwitchContext, targetPath: string): string {
    return path.relative(context.rootDir, targetPath) || ".";
}

function shouldFallbackToCopy(error: unknown): boolean {
    return (
        error instanceof Error &&
        "code" in error &&
        MOVE_FALLBACK_ERROR_CODES.has(String(error.code))
    );
}

async function pathExists(targetPath: string): Promise<boolean> {
    try {
        await access(targetPath);
        return true;
    } catch (error) {
        if (isMissingPathError(error)) {
            return false;
        }

        throw error;
    }
}

async function getPathKind(targetPath: string): Promise<PathKind> {
    try {
        const stats = await lstat(targetPath);
        return stats.isDirectory() ? "directory" : "other";
    } catch (error) {
        if (isMissingPathError(error)) {
            return "missing";
        }

        throw error;
    }
}

async function isDirectoryPath(targetPath: string): Promise<boolean> {
    return (await getPathKind(targetPath)) === "directory";
}

async function assertManagedDirectoryPath(
    context: SwitchContext,
    targetPath: string,
    label: string,
): Promise<PathKind> {
    const pathKind = await getPathKind(targetPath);

    if (pathKind === "other") {
        throw new Error(
            `${label} at ${formatPath(context, targetPath)} exists but is not a directory.`,
        );
    }

    return pathKind;
}

function logTransferCounts(
    context: SwitchContext,
    transferCounts: TransferCounts,
    destinationPath: string,
): void {
    context.logger.verbose(
        `Transferred ${transferCounts.movedCount} paths by move and ${transferCounts.copiedCount} paths by copy into ${formatPath(
            context,
            destinationPath,
        )}.`,
    );
}

function logFirstFailedPath(
    context: SwitchContext,
    failedPaths: readonly string[],
    message: string,
): void {
    const failedPath = first(failedPaths);

    if (failedPath === null) {
        return;
    }

    context.logger.verbose(`${message} ${formatPath(context, failedPath)}`);
}

async function readMarkerEnv(dirPath: string): Promise<EnvName | null> {
    try {
        const rawValue = await readFile(getMarkerPath(dirPath), "utf8");
        return normalizeEnvName(rawValue);
    } catch (error) {
        if (isMissingPathError(error)) {
            return null;
        }

        throw error;
    }
}

async function inferEnvFromNodeModules(dirPath: string): Promise<EnvName | null> {
    const binDirPath = path.join(dirPath, ".bin");

    try {
        const binEntries = await readdir(binDirPath);
        let foundWindowsShim = false;

        for (const entryName of binEntries) {
            if (entryName.endsWith(".cmd") || entryName.endsWith(".ps1")) {
                foundWindowsShim = true;
                continue;
            }

            const entryStats = await lstat(path.join(binDirPath, entryName));

            if (entryStats.isSymbolicLink()) {
                return "wsl";
            }
        }

        return foundWindowsShim ? "win" : null;
    } catch (error) {
        if (isMissingPathError(error)) {
            return null;
        }

        throw error;
    }
}

async function detectStoredEnv(
    context: SwitchContext,
    dirPath: string,
    label: string,
): Promise<DetectedStoredEnv> {
    const markerEnv = await readMarkerEnv(dirPath);

    if (markerEnv !== null) {
        context.logger.verbose(
            `Detected ${label} environment from ${formatPath(
                context,
                getMarkerPath(dirPath),
            )}: ${markerEnv}.`,
        );
        return { env: markerEnv, source: "marker" };
    }

    const inferredEnv = await inferEnvFromNodeModules(dirPath);

    if (inferredEnv !== null) {
        context.logger.verbose(
            `Detected ${label} environment from ${formatPath(
                context,
                path.join(dirPath, ".bin"),
            )}: ${inferredEnv}.`,
        );
        return { env: inferredEnv, source: "bin" };
    }

    context.logger.verbose(
        `Could not determine the ${label} environment from ${ENV_MARKER_NAME} or .bin.`,
    );

    return { env: null, source: "unknown" };
}

async function writeMarkerEnv(dirPath: string, envName: EnvName): Promise<void> {
    await mkdir(dirPath, { recursive: true });
    await writeFile(getMarkerPath(dirPath), `${envName}\n`, "utf8");
}

async function getMeaningfulEntryNames(dirPath: string): Promise<string[]> {
    try {
        const entryNames = await readdir(dirPath);
        return entryNames.filter(
            (entryName) => !IGNORED_EMPTY_ENTRY_NAMES.has(entryName),
        );
    } catch (error) {
        if (isMissingPathError(error)) {
            return [];
        }

        throw error;
    }
}

async function isDirectoryEffectivelyEmpty(dirPath: string): Promise<boolean> {
    return (await getMeaningfulEntryNames(dirPath)).length === 0;
}

async function findBrokenBinSymlink(
    dirPath: string,
): Promise<string | null> {
    const binDirPath = path.join(dirPath, ".bin");

    try {
        const entryNames = await readdir(binDirPath);

        for (const entryName of entryNames) {
            const entryPath = path.join(binDirPath, entryName);
            const entryStats = await lstat(entryPath);

            if (!entryStats.isSymbolicLink()) {
                continue;
            }

            const linkTargetPath = path.resolve(
                binDirPath,
                await readlink(entryPath),
            );

            if (!(await pathExists(linkTargetPath))) {
                return entryPath;
            }
        }

        return null;
    } catch (error) {
        if (isMissingPathError(error)) {
            return null;
        }

        throw error;
    }
}

async function clearDirectoryContentsBestEffort(
    dirPath: string,
): Promise<string[]> {
    try {
        const entryNames = await readdir(dirPath);
        const failedPaths: string[] = [];

        for (const entryName of entryNames) {
            const entryPath = path.join(dirPath, entryName);

            try {
                await rm(entryPath, { force: true, recursive: true });
            } catch (error) {
                if (!isMissingPathError(error)) {
                    failedPaths.push(entryPath);
                }
            }
        }

        return failedPaths;
    } catch (error) {
        if (isMissingPathError(error)) {
            return [];
        }

        throw error;
    }
}

async function removeDirBestEffort(dirPath: string): Promise<void> {
    try {
        await rm(dirPath, { force: true, recursive: true });
    } catch (error) {
        if (!isMissingPathError(error)) {
            throw error;
        }
    }
}

async function removePathBestEffort(targetPath: string): Promise<boolean> {
    try {
        await rm(targetPath, { force: true, recursive: true });
        return true;
    } catch (error) {
        if (isMissingPathError(error)) {
            return true;
        }

        return false;
    }
}

async function ensureDestinationMatchesSourceType(
    context: SwitchContext,
    sourcePath: string,
    destinationPath: string,
): Promise<void> {
    const sourceStats = await lstat(sourcePath);
    const destinationKind = await getPathKind(destinationPath);

    if (destinationKind === "missing") {
        return;
    }

    if (sourceStats.isDirectory() && !sourceStats.isSymbolicLink()) {
        if (destinationKind === "directory") {
            return;
        }
    } else if (destinationKind === "other") {
        return;
    }

    if (!(await removePathBestEffort(destinationPath))) {
        throw new Error(
            `Could not remove incompatible destination path ${formatPath(
                context,
                destinationPath,
            )}.`,
        );
    }
}

async function validateCacheForRestore(
    context: SwitchContext,
    cacheDirPath: string,
    expectedEnv: EnvName,
    project: ProjectContext,
): Promise<boolean> {
    const cacheLabel = path.basename(cacheDirPath);

    if (await isDirectoryEffectivelyEmpty(cacheDirPath)) {
        const cacheSyncStatus = await getManagedTreeSyncStatus(
            cacheDirPath,
            expectedEnv,
            project,
        );

        if (project.expectsEmptyInstall && cacheSyncStatus !== "unknown") {
            context.logger.verbose(
                `${cacheLabel} is an effectively empty managed ${expectedEnv} cache, so it can still be restored.`,
            );
            return true;
        }

        context.logger.verbose(
            `${cacheLabel} is empty or only has metadata, so it will be ignored.`,
        );
        await removeDirBestEffort(cacheDirPath);
        return false;
    }

    const brokenBinSymlinkPath = await findBrokenBinSymlink(cacheDirPath);

    if (brokenBinSymlinkPath !== null) {
        context.logger.verbose(
            `${cacheLabel} has a broken symlink at ${formatPath(
                context,
                brokenBinSymlinkPath,
            )}, so it will be ignored.`,
        );
        return false;
    }

    const cacheState = await detectStoredEnv(context, cacheDirPath, cacheLabel);

    if (cacheState.env !== null && cacheState.env !== expectedEnv) {
        throw new Error(
            `${cacheLabel} is labeled ${cacheState.env}, expected ${expectedEnv}.`,
        );
    }

    return true;
}

async function canRestoreCache(
    context: SwitchContext,
    cacheDirPath: string,
    expectedEnv: EnvName,
    project: ProjectContext,
): Promise<boolean> {
    return (
        (await isDirectoryPath(cacheDirPath)) &&
        (await validateCacheForRestore(
            context,
            cacheDirPath,
            expectedEnv,
            project,
        ))
    );
}

async function isCurrentTreeOutOfDate(
    context: SwitchContext,
    project: ProjectContext,
    dirPath: string,
): Promise<boolean> {
    if (!project.installInputsMatchLockfile) {
        return true;
    }

    return (
        (await getManagedTreeSyncStatus(
            dirPath,
            context.currentEnv,
            project,
        )) === "stale"
    );
}

function logOutOfDateTree(
    context: SwitchContext,
    project: ProjectContext,
    targetPath: string,
): void {
    if (!project.installInputsMatchLockfile) {
        context.logger.verbose(
            `${formatPath(
                context,
                targetPath,
            )} does not match the current package.json and package-lock.json dependency inputs. A fresh ${context.currentEnv} install is needed.`,
        );
        return;
    }

    context.logger.verbose(
        `${formatPath(
            context,
            targetPath,
        )} was prepared for ${context.currentEnv}, but its saved dependency state does not match the current project files. A fresh ${context.currentEnv} install is needed.`,
    );
}

async function transferPath(
    context: SwitchContext,
    sourcePath: string,
    destinationPath: string,
): Promise<TransferCounts> {
    try {
        await rename(sourcePath, destinationPath);
        return { copiedCount: 0, movedCount: 1 };
    } catch (error) {
        if (isMissingPathError(error) || !shouldFallbackToCopy(error)) {
            throw error;
        }

        await ensureDestinationMatchesSourceType(
            context,
            sourcePath,
            destinationPath,
        );

        const sourceStats = await lstat(sourcePath);

        if (sourceStats.isDirectory() && !sourceStats.isSymbolicLink()) {
            context.logger.verbose(
                `Could not move ${formatPath(
                    context,
                    sourcePath,
                )} directly (${getErrorCode(
                    error,
                )}); moving its children individually.`,
            );

            await mkdir(destinationPath, { recursive: true });

            let copiedCount = 0;
            let movedCount = 0;
            const entryNames = await readdir(sourcePath);

            for (const entryName of entryNames) {
                const childCounts = await transferPath(
                    context,
                    path.join(sourcePath, entryName),
                    path.join(destinationPath, entryName),
                );

                copiedCount += childCounts.copiedCount;
                movedCount += childCounts.movedCount;
            }

            const remainingSourceFailures =
                await clearDirectoryContentsBestEffort(sourcePath);

            logFirstFailedPath(
                context,
                remainingSourceFailures,
                `Some original entries remain under ${formatPath(
                    context,
                    sourcePath,
                )} after transfer. First locked path:`,
            );

            if (!(await removePathBestEffort(sourcePath))) {
                context.logger.verbose(
                    `Could not remove the original directory ${formatPath(
                        context,
                        sourcePath,
                    )} after transfer.`,
                );
            }

            return { copiedCount, movedCount };
        }

        context.logger.verbose(
            `Could not move ${formatPath(
                context,
                sourcePath,
            )} directly (${getErrorCode(error)}); copying it instead.`,
        );

        await cp(sourcePath, destinationPath, CP_OPTIONS);

        if (!(await removePathBestEffort(sourcePath))) {
            context.logger.verbose(
                `Copied ${formatPath(
                    context,
                    sourcePath,
                )} to ${formatPath(
                    context,
                    destinationPath,
                )}, but could not remove the original.`,
            );
        }

        return { copiedCount: 1, movedCount: 0 };
    }
}

async function stageManagedTree(
    context: SwitchContext,
    sourceDirPath: string,
    stagingDirPath: string,
    envName: EnvName,
): Promise<TransferCounts> {
    context.logger.verbose(
        `Preparing staging folder ${formatPath(context, stagingDirPath)}.`,
    );

    await removeDirBestEffort(stagingDirPath);

    const transferCounts = await transferPath(
        context,
        sourceDirPath,
        stagingDirPath,
    );

    await writeMarkerEnv(stagingDirPath, envName);
    logTransferCounts(context, transferCounts, stagingDirPath);

    return transferCounts;
}

async function saveActiveNodeModules(
    context: SwitchContext,
    activeDirPath: string,
    cacheDirPath: string,
    envName: EnvName,
): Promise<void> {
    const stagingDirPath = getStagingDir(cacheDirPath);

    context.logger.verbose(
        `Refreshing ${formatPath(context, cacheDirPath)} from ${formatPath(
            context,
            activeDirPath,
        )}.`,
    );

    await stageManagedTree(context, activeDirPath, stagingDirPath, envName);

    context.logger.verbose(
        `Replacing ${formatPath(context, cacheDirPath)} with the staged copy.`,
    );

    await removeDirBestEffort(cacheDirPath);
    await rename(stagingDirPath, cacheDirPath);
    context.logger.info(
        `Saved ${envName} dependencies to ${formatPath(context, cacheDirPath)}.`,
    );
}

async function restoreCachedNodeModules(
    context: SwitchContext,
    cacheDirPath: string,
    activeDirPath: string,
    envName: EnvName,
): Promise<void> {
    const activeDirKind = await getPathKind(activeDirPath);

    if (activeDirKind === "directory") {
        const activeClearFailures =
            await clearDirectoryContentsBestEffort(activeDirPath);

        if (activeClearFailures.length > 0) {
            logFirstFailedPath(
                context,
                activeClearFailures,
                `Could not fully clear ${ACTIVE_DIR_NAME}; continuing anyway. First locked path:`,
            );
        } else if (await removePathBestEffort(activeDirPath)) {
            context.logger.verbose(
                `Removed the empty ${formatPath(
                    context,
                    activeDirPath,
                )} directory so the restore can move it back directly.`,
            );
        }
    }

    context.logger.verbose(
        `Restoring ${formatPath(context, cacheDirPath)} into ${formatPath(
            context,
            activeDirPath,
        )}.`,
    );

    const transferCounts = await transferPath(
        context,
        cacheDirPath,
        activeDirPath,
    );

    await writeMarkerEnv(activeDirPath, envName);
    context.logger.info(
        `Restored ${envName} dependencies from ${formatPath(
            context,
            cacheDirPath,
        )}.`,
    );
    logTransferCounts(context, transferCounts, activeDirPath);

    if (await isDirectoryPath(cacheDirPath)) {
        context.logger.verbose(
            `Some cached paths remain in ${formatPath(
                context,
                cacheDirPath,
            )} because they could not be removed after copy fallback.`,
        );
    }
}

async function prepareActiveDirForFreshInstall(
    context: SwitchContext,
    reason: string,
): Promise<void> {
    context.logger.verbose(reason);

    const activeDirKind = await getPathKind(context.activeDirPath);

    if (activeDirKind === "directory") {
        const activeClearFailures = await clearDirectoryContentsBestEffort(
            context.activeDirPath,
        );

        logFirstFailedPath(
            context,
            activeClearFailures,
            `Could not fully clear ${ACTIVE_DIR_NAME} before a fresh install. First locked path:`,
        );
    }

    await writeMarkerEnv(context.activeDirPath, context.currentEnv);
    context.logger.info(
        `Prepared ${ACTIVE_DIR_NAME} for a fresh ${context.currentEnv} install.`,
    );
    context.logger.verbose(
        `Left ${ACTIVE_DIR_NAME} ready for a fresh ${context.currentEnv} install.`,
    );
}

async function restoreCurrentCacheAndCheck(
    context: SwitchContext,
    project: ProjectContext,
): Promise<SwitchResult> {
    await restoreCachedNodeModules(
        context,
        context.currentCacheDirPath,
        context.activeDirPath,
        context.currentEnv,
    );

    context.logger.verbose(
        `Restored ${context.currentEnv} modules into ${ACTIVE_DIR_NAME}.`,
    );

    const needsInstall = await isCurrentTreeOutOfDate(
        context,
        project,
        context.activeDirPath,
    );

    if (needsInstall) {
        logOutOfDateTree(context, project, context.activeDirPath);
    }

    return { currentEnv: context.currentEnv, needsInstall };
}

export async function syncActiveNodeModulesState(
    rootDir: string,
    envName: EnvName,
    project: ProjectContext,
): Promise<boolean> {
    const activeDirPath = getActiveDir(rootDir);

    await writeMarkerEnv(activeDirPath, envName);

    async function writeStateFingerprint(
        lockfileHash: string,
    ): Promise<boolean> {
        await writeManagedTreeStateSnapshot(
            activeDirPath,
            envName,
            createManagedTreeFingerprint(project, lockfileHash),
        );

        return false;
    }

    if (!project.installInputsMatchLockfile) {
        return await writeStateFingerprint(
            `stale:${project.fingerprint.lockfileHash}`,
        );
    }

    const installedTreeLockfileHash = await loadInstalledTreeLockfileHash(rootDir);

    if (installedTreeLockfileHash === project.fingerprint.lockfileHash) {
        await writeManagedTreeState(activeDirPath, envName, project);
        return true;
    }

    if (installedTreeLockfileHash !== null) {
        return await writeStateFingerprint(installedTreeLockfileHash);
    }

    if (
        project.expectsEmptyInstall &&
        (await isDirectoryEffectivelyEmpty(activeDirPath))
    ) {
        await writeManagedTreeState(activeDirPath, envName, project);
        return true;
    }

    await clearManagedTreeState(activeDirPath);
    return false;
}

export async function markActiveNodeModulesStateStale(
    rootDir: string,
    envName: EnvName,
    project: ProjectContext,
): Promise<void> {
    const activeDirPath = getActiveDir(rootDir);

    await writeMarkerEnv(activeDirPath, envName);
    await writeManagedTreeStateSnapshot(
        activeDirPath,
        envName,
        createManagedTreeFingerprint(
            project,
            `stale:${project.fingerprint.lockfileHash}`,
        ),
    );
}

export async function switchNodeModules(
    rootDir: string,
    logger: Logger,
    project: ProjectContext,
): Promise<SwitchResult> {
    const currentEnv = detectCurrentEnv();
    const oppositeEnv = getOppositeEnv(currentEnv);
    const context: SwitchContext = {
        activeDirPath: getActiveDir(rootDir),
        currentCacheDirPath: getCacheDir(rootDir, currentEnv),
        currentEnv,
        logger,
        oppositeCacheDirPath: getCacheDir(rootDir, oppositeEnv),
        oppositeEnv,
        rootDir,
    };

    const activeDirKind = await assertManagedDirectoryPath(
        context,
        context.activeDirPath,
        ACTIVE_DIR_NAME,
    );

    await assertManagedDirectoryPath(
        context,
        context.currentCacheDirPath,
        path.basename(context.currentCacheDirPath),
    );
    await assertManagedDirectoryPath(
        context,
        context.oppositeCacheDirPath,
        path.basename(context.oppositeCacheDirPath),
    );

    logger.verbose(`Runtime environment: ${currentEnv}.`);
    logger.verbose(
        `Using ${formatPath(
            context,
            context.activeDirPath,
        )} as active modules, ${formatPath(
            context,
            context.currentCacheDirPath,
        )} as the ${currentEnv} cache, and ${formatPath(
            context,
            context.oppositeCacheDirPath,
        )} as the ${oppositeEnv} cache.`,
    );

    if (activeDirKind === "missing") {
        logger.verbose(`Active folder ${formatPath(context, context.activeDirPath)} does not exist.`);

        if (
            await canRestoreCache(
                context,
                context.currentCacheDirPath,
                currentEnv,
                project,
            )
        ) {
            return await restoreCurrentCacheAndCheck(context, project);
        }

        logger.verbose(
            `No ${ACTIVE_DIR_NAME} or usable ${path.basename(
                context.currentCacheDirPath,
            )} folder was found. A fresh ${currentEnv} install is needed.`,
        );
        logger.info(
            `No usable ${currentEnv} dependency tree was found in this project.`,
        );

        return { currentEnv, needsInstall: true };
    }

    const activeState = await detectStoredEnv(
        context,
        context.activeDirPath,
        ACTIVE_DIR_NAME,
    );

    if (activeState.env === currentEnv) {
        const activeDirIsEmpty = await isDirectoryEffectivelyEmpty(
            context.activeDirPath,
        );
        const activeTreeSyncStatus = await getManagedTreeSyncStatus(
            context.activeDirPath,
            currentEnv,
            project,
        );
        const brokenBinSymlinkPath = await findBrokenBinSymlink(
            context.activeDirPath,
        );

        if (
            (
                brokenBinSymlinkPath !== null ||
                (activeDirIsEmpty && activeTreeSyncStatus !== "current")
            ) &&
            (await canRestoreCache(
                context,
                context.currentCacheDirPath,
                currentEnv,
                project,
            ))
        ) {
            if (activeDirIsEmpty) {
                logger.verbose(
                    `${ACTIVE_DIR_NAME} matches ${currentEnv}, but it is effectively empty, so the ${currentEnv} cache will be restored.`,
                );
            } else if (brokenBinSymlinkPath !== null) {
                logger.verbose(
                    `${ACTIVE_DIR_NAME} matches ${currentEnv}, but ${formatPath(
                        context,
                        brokenBinSymlinkPath,
                    )} is broken, so the ${currentEnv} cache will be restored.`,
                );
            }

            return await restoreCurrentCacheAndCheck(context, project);
        }

        if (activeState.source !== "marker") {
            logger.verbose(
                `Writing a fresh marker to ${formatPath(
                    context,
                    getMarkerPath(context.activeDirPath),
                )}.`,
            );
            await writeMarkerEnv(context.activeDirPath, currentEnv);
        }

        if (activeDirIsEmpty) {
            if (
                project.expectsEmptyInstall &&
                activeTreeSyncStatus === "current"
            ) {
                logger.verbose(
                    `${ACTIVE_DIR_NAME} matches ${currentEnv} and its saved dependency state is current.`,
                );
                logger.info(`Using existing ${currentEnv} dependencies.`);
                return { currentEnv, needsInstall: false };
            }

            logger.verbose(
                `${ACTIVE_DIR_NAME} matches ${currentEnv}, but it is effectively empty and no ${path.basename(
                    context.currentCacheDirPath,
                )} cache is available. A fresh ${currentEnv} install is needed.`,
            );
            return { currentEnv, needsInstall: true };
        }

        if (brokenBinSymlinkPath !== null) {
            logger.verbose(
                `${ACTIVE_DIR_NAME} matches ${currentEnv}, but ${formatPath(
                    context,
                    brokenBinSymlinkPath,
                )} is broken and no ${path.basename(
                    context.currentCacheDirPath,
                )} cache is available. A fresh ${currentEnv} install is needed.`,
            );
            return { currentEnv, needsInstall: true };
        }

        const needsInstall = await isCurrentTreeOutOfDate(
            context,
            project,
            context.activeDirPath,
        );

        if (needsInstall) {
            logOutOfDateTree(context, project, context.activeDirPath);
            return { currentEnv, needsInstall: true };
        }

        logger.verbose(`${ACTIVE_DIR_NAME} already matches ${currentEnv}.`);
        logger.info(`Using existing ${currentEnv} dependencies.`);
        return { currentEnv, needsInstall: false };
    }

    if (activeState.env === null) {
        if (
            await canRestoreCache(
                context,
                context.currentCacheDirPath,
                currentEnv,
                project,
            )
        ) {
            logger.verbose(
                `${ACTIVE_DIR_NAME} has no reliable environment marker, so the ${currentEnv} cache will be restored instead of trusting the active tree.`,
            );
            return await restoreCurrentCacheAndCheck(context, project);
        }

        await prepareActiveDirForFreshInstall(
            context,
            `${ACTIVE_DIR_NAME} has no reliable environment marker, so it will be replaced with a fresh ${currentEnv} install.`,
        );

        return { currentEnv, needsInstall: true };
    }

    logger.verbose(
        `Active ${ACTIVE_DIR_NAME} belongs to ${activeState.env}, so a swap is needed.`,
    );

    await saveActiveNodeModules(
        context,
        context.activeDirPath,
        context.oppositeCacheDirPath,
        activeState.env,
    );

    logger.verbose(
        `Saved ${activeState.env} modules to ${path.basename(
            context.oppositeCacheDirPath,
        )}.`,
    );

    if (
        await canRestoreCache(
            context,
            context.currentCacheDirPath,
            currentEnv,
            project,
        )
    ) {
        logger.verbose(
            `Found ${formatPath(context, context.currentCacheDirPath)} for the current environment.`,
        );
        return await restoreCurrentCacheAndCheck(context, project);
    }

    await prepareActiveDirForFreshInstall(
        context,
        `No ${formatPath(
            context,
            context.currentCacheDirPath,
        )} cache exists yet, so ${ACTIVE_DIR_NAME} will be replaced with a fresh ${currentEnv} install.`,
    );

    return { currentEnv, needsInstall: true };
}
