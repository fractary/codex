/**
 * MemoryReader - Lists, shows and searches memories, read only
 *
 * Without a commit it reads the working tree through MemorySearcher, synced
 * memories included. The searcher then writes its index file into the cache
 * folder, and no other file is written. At a commit it reads through
 * MemoryCommitReader, and nothing is written.
 *
 * See docs/specs/memory-for-runs.md (MR8).
 */

import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { relative, sep } from 'path'
import {
  type MemoryConfig,
  type MemoryEntry,
  type MemoryFrontmatter,
  type MemoryListOptions,
  type MemoryReadQuery,
  type MemoryReadResult,
  type MemorySearchQuery,
  type MemorySearchResult,
  type MemoryShowOptions,
  MEMORY_STATUSES,
  MEMORY_TYPE_PREFIXES,
} from './types.js'
import {
  MemoryCommitReader,
  checkLimit,
  compareText,
  sortableScore,
} from './commit-reader.js'
import { bodyAfterFrontmatter, parseFrontmatter } from './frontmatter.js'
import { checkStatuses, matchesQuery, relevanceScore, textOf } from './query.js'
import { MemorySearcher } from './searcher.js'

/** The entries that were read, before any filter */
interface ReadEntries {
  commit: string | null
  entries: MemoryEntry[]
}

function idOf({ memory_id, id }: MemoryFrontmatter): string {
  return textOf(memory_id) || textOf(id)
}

function compareEntries(a: MemoryEntry, b: MemoryEntry): number {
  return compareText(a.id, b.id) || compareText(a.path, b.path)
}

function compareScored(
  a: MemoryEntry & { score: number },
  b: MemoryEntry & { score: number }
): number {
  const scoreA = sortableScore(a.score)
  const scoreB = sortableScore(b.score)
  if (scoreA !== scoreB) return scoreA > scoreB ? -1 : 1
  return compareEntries(a, b)
}

/**
 * Git object ID of a file's content, in a repository with SHA-1 object IDs
 *
 * Computed here, because the project need not be a git repository.
 */
function blobId(bytes: Buffer): string {
  return createHash('sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex')
}

/**
 * Throw when a value is given and is not one of those allowed
 */
function checkOneOf(
  name: string,
  value: unknown,
  allowed: readonly string[]
): void {
  if (value === undefined || allowed.some(item => item === value)) return
  const shown = typeof value === 'string' ? `"${value}"` : String(value)
  throw new Error(
    `Invalid ${name}: ${shown}. Expected one of: ${allowed.join(', ')}`
  )
}

/**
 * Throw when a query names a status or a type that does not exist
 *
 * Such a query would match nothing, which looks like an empty memory.
 */
function checkQuery(query: MemorySearchQuery): void {
  checkStatuses(query.statuses)
  for (const status of query.statuses ?? []) {
    // Not left to checkOneOf, which takes undefined as not given
    checkOneOf('status', status ?? null, MEMORY_STATUSES)
  }
  checkOneOf('status', query.status, MEMORY_STATUSES)
  checkOneOf(
    'memory type',
    query.memory_type,
    Object.keys(MEMORY_TYPE_PREFIXES)
  )
}

/**
 * MemoryReader gives memories of the working tree or of a commit, in one shape
 */
export class MemoryReader {
  private projectRoot: string
  private searcher: MemorySearcher
  private commitReader: MemoryCommitReader

  constructor(projectRoot: string, config?: Partial<MemoryConfig>) {
    this.projectRoot = projectRoot
    this.searcher = new MemorySearcher(projectRoot, config)
    this.commitReader = new MemoryCommitReader(projectRoot, config)
  }

  /**
   * List memories, by ID and then by path
   */
  list(options: MemoryListOptions = {}): MemoryReadResult {
    const { at, memory_type, statuses } = options
    const filter: MemorySearchQuery = { memory_type, statuses }
    checkQuery(filter)
    const limit =
      options.limit === undefined ? undefined : checkLimit(options.limit)

    const { commit, entries } = this.read(at)
    const matching = entries
      .filter(entry => matchesQuery(entry.frontmatter, filter))
      .sort(compareEntries)
    return {
      commit,
      total: matching.length,
      entries: matching.slice(0, limit),
    }
  }

  /**
   * Get every memory whose ID is exactly the one given, normally one
   */
  show(id: string, options: MemoryShowOptions = {}): MemoryReadResult {
    if (typeof id !== 'string' || id === '') {
      throw new Error('An ID is required: "id" must be a non-empty string')
    }

    const { commit, entries } = this.read(options.at)
    const matching = entries
      .filter(entry => entry.id === id)
      .sort(compareEntries)
    return { commit, total: matching.length, entries: matching }
  }

  /**
   * Search memories, by score and then by ID and by path
   *
   * Filters and scores as MemorySearcher does.
   */
  search(query: MemoryReadQuery): MemoryReadResult {
    checkQuery(query)
    const limit = checkLimit(query.limit)

    const { commit, entries } = this.read(query.at)
    const matching = entries
      .filter(entry => matchesQuery(entry.frontmatter, query))
      .map(entry => ({
        ...entry,
        score: relevanceScore(entry.frontmatter, entry.source, query),
      }))
      .sort(compareScored)
    return {
      commit,
      total: matching.length,
      entries: matching.slice(0, limit),
    }
  }

  private read(at: string | undefined): ReadEntries {
    return at === undefined ? this.readWorkingTree() : this.readCommit(at)
  }

  private readCommit(at: string): ReadEntries {
    // Resolved once, so that the commit reported is the one that is read
    const commit = this.commitReader.resolveCommit(at)
    const entries = this.commitReader
      .list({ at: commit })
      .map(({ path, blob, frontmatter, body }) => ({
        id: idOf(frontmatter),
        path,
        hash: blob,
        source: 'local',
        frontmatter,
        body,
      }))
    return { commit, entries }
  }

  /**
   * Read every entry that the searcher finds
   *
   * The searcher gets no filter. Its index can be older than a file, so the
   * filters and the score are applied to the text that is returned.
   */
  private readWorkingTree(): ReadEntries {
    const entries = this.searcher
      .search({ limit: Number.MAX_SAFE_INTEGER })
      .map(result => this.readFile(result))
      .filter(entry => entry !== null)
    return { commit: null, entries }
  }

  /**
   * Read one file, once, so that hash, front matter and body are of the same
   * bytes. Null when the file is gone.
   */
  private readFile(result: MemorySearchResult): MemoryEntry | null {
    let bytes: Buffer
    try {
      bytes = readFileSync(result.filePath)
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code === 'ENOENT' || code === 'ENOTDIR') return null
      throw error
    }

    const content = bytes.toString('utf-8')
    const frontmatter = parseFrontmatter(content) ?? result.entry.frontmatter
    return {
      id: idOf(frontmatter),
      path: relative(this.projectRoot, result.filePath).split(sep).join('/'),
      hash: blobId(bytes),
      source: result.source,
      frontmatter,
      body: bodyAfterFrontmatter(content),
    }
  }
}
