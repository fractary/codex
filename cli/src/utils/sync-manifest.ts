/**
 * Sync manifest of a pull
 *
 * Records which files a pull read from the codex repository, and at which commit.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { calculateContentHash, createSyncManager } from '@fractary/codex';
import type { FileSyncStatus, LocalStorage, SyncPlan, SyncResult } from '@fractary/codex';

/**
 * File name of the manifest, at the top of the cache folder
 *
 * The cache commands read and remove folders there, and pass over files.
 */
export const SYNC_MANIFEST_FILE = 'sync-manifest.json';

/**
 * Write the manifest into the folder that the pull wrote to
 *
 * Takes the files that were copied, and those that the plan skipped because
 * they are the same at this commit. Entries of other files stay as they are.
 */
export async function recordPull(pull: {
  localStorage: LocalStorage;
  organization: string;
  project: string;
  plan: SyncPlan;
  failed: SyncResult['errors'];
  codexCommit?: string;
}): Promise<void> {
  const { plan } = pull;
  const failed = new Set(pull.failed.map(f => f.path));
  const candidates: FileSyncStatus[] = [
    ...plan.files.filter(f => !failed.has(f.path)),
    // The manifest takes no skipped file, and this one is as good as written
    ...plan.skipped
      .filter(f => f.reason === 'Files are identical')
      .map(f => ({ ...f, operation: 'update' as const }))
  ];

  const files: FileSyncStatus[] = [];
  for (const file of candidates) {
    if (file.operation === 'delete') {
      files.push(file);
      continue;
    }
    try {
      // From the bytes: the plan has no hash for a skipped file, and for a
      // binary file it has the hash and the size of its text
      const content = await fs.readFile(path.join(plan.target, file.path));
      files.push({ ...file, size: content.length, hash: calculateContentHash(content) });
    } catch {
      // Not in the cache folder, so there is nothing to record
    }
  }

  const manager = createSyncManager({
    localStorage: pull.localStorage,
    manifestPath: path.join(plan.target, SYNC_MANIFEST_FILE)
  });
  await manager.updateManifest(pull.organization, pull.project, files, {
    source: 'remote',
    codexCommit: pull.codexCommit
  });
}
