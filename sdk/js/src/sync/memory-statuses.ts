/**
 * Memory entries that sync holds back by their status
 *
 * The config key sync.to_codex.memory_statuses lists the statuses of the
 * memory entries that a send takes to the codex repository.
 */

import micromatch from 'micromatch'
import { ConfigurationError } from '../errors/index.js'
import { parseFrontmatter } from '../memory/frontmatter.js'
import { MEMORY_STATUSES, type MemoryStatus } from '../memory/types.js'
import { BUILT_IN_TYPES } from '../types/built-in.js'

const KEY = 'sync.to_codex.memory_statuses'

/**
 * Return the value of the key, or throw when it is not a list of statuses
 *
 * Undefined, for a config without the key, is returned as it is. An empty list
 * is a list, and no entry has a status in it.
 */
export function checkMemoryStatuses(
  value: unknown
): readonly MemoryStatus[] | undefined {
  if (value === undefined) return undefined
  const expected = `Expected a list of: ${MEMORY_STATUSES.join(', ')}`
  if (!Array.isArray(value)) {
    throw new ConfigurationError(
      `Invalid ${KEY}: ${JSON.stringify(value)} is not a list. ${expected}`
    )
  }
  for (const status of value as unknown[]) {
    if (!(MEMORY_STATUSES as readonly unknown[]).includes(status)) {
      throw new ConfigurationError(
        `Invalid ${KEY}: ${JSON.stringify(status)} is not a status. ${expected}`
      )
    }
  }
  return value as MemoryStatus[]
}

/**
 * Why an entry with this status is held back, or null when it is sent
 */
function reasonToHold(
  status: unknown,
  statuses: readonly MemoryStatus[]
): string | null {
  // Front matter gives null for a key with no value
  if (status === undefined || status === null) {
    return `entry has no status, and only those in ${KEY} are sent`
  }
  if (typeof status !== 'string') {
    return `status of the entry is not a text, and only those in ${KEY} are sent`
  }
  if ((statuses as readonly string[]).includes(status)) return null
  return `status ${JSON.stringify(status)} is not in ${KEY}`
}

/**
 * Find the files that are memory entries with a status outside the list
 *
 * A file is an entry when its path is one that the memory type syncs and its
 * front matter reads as an entry. Only files with such a path are read.
 *
 * A name that starts with a dot is matched too. A send takes such files, and
 * a proposal that was cut short leaves one with the text of a draft.
 *
 * @param paths - Paths relative to the project root
 * @param statuses - Statuses that are sent
 * @param read - Reads the text of a file
 * @returns Reason for each path that is held back
 */
export async function findHeldBackEntries(
  paths: string[],
  statuses: readonly MemoryStatus[],
  read: (path: string) => Promise<string>
): Promise<Map<string, string>> {
  const patterns = BUILT_IN_TYPES.memory?.syncPatterns ?? []
  const heldBack = new Map<string, string>()

  for (const path of paths) {
    if (!micromatch.isMatch(path, patterns, { dot: true })) continue
    const entry = parseFrontmatter(await read(path))
    if (!entry) continue
    const reason = reasonToHold(entry.status, statuses)
    if (reason !== null) heldBack.set(path, reason)
  }

  return heldBack
}
