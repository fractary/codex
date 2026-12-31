/**
 * MemoryCommitReader - Memory entries as they were at a git commit
 *
 * Reads git objects only. It does not look at the working tree, the index
 * or the synced memories, and it writes no file.
 *
 * See docs/specs/memory-for-runs.md (MR4).
 */

import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { join, relative, sep } from 'path'
import {
  type MemoryConfig,
  type MemoryCommitEntry,
  type MemoryCommitListOptions,
  type MemoryCommitSearchQuery,
  type MemoryCommitSearchResult,
  DEFAULT_MEMORY_CONFIG,
} from './types.js'
import { bodyAfterFrontmatter, parseFrontmatter } from './frontmatter.js'
import { checkStatuses, matchesQuery, relevanceScore } from './query.js'

const DEFAULT_LIMIT = 20

/**
 * Most bytes taken from one git call (Node's default is 1 MiB)
 *
 * All entries come from one call, so this limits the whole memory folder.
 * Beyond it Node stops git and the call throws. The list is never cut short.
 */
const MAX_GIT_OUTPUT_BYTES = 256 * 1024 * 1024

const SYMLINK_MODE = '120000'

/**
 * Error thrown by execFileSync, with the fields read here
 */
interface GitCallError {
  code?: string
  /** Exit code of git. Not a number when git did not run to its end */
  status?: number | null
  stderr?: Buffer
}

/**
 * Compare by code units, so the order does not depend on the locale
 */
function compareText(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/**
 * ID used for the order. A key with no value is parsed as an empty list,
 * which String() turns into an empty text.
 */
function idOf(entry: MemoryCommitEntry): string {
  const { memory_id, id } = entry.frontmatter
  return String(memory_id ?? '') || String(id ?? '')
}

function compareEntries(a: MemoryCommitEntry, b: MemoryCommitEntry): number {
  return compareText(idOf(a), idOf(b)) || compareText(a.path, b.path)
}

/**
 * Score used for the order. A success count that is not a number gives a
 * score of NaN, which has no place in an order, so it goes last.
 */
function sortableScore(score: number): number {
  return Number.isNaN(score) ? Number.NEGATIVE_INFINITY : score
}

function compareResults(
  a: MemoryCommitSearchResult,
  b: MemoryCommitSearchResult
): number {
  const scoreA = sortableScore(a.score)
  const scoreB = sortableScore(b.score)
  if (scoreA !== scoreB) return scoreA > scoreB ? -1 : 1
  return compareEntries(a.entry, b.entry)
}

function checkLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error(
      `Invalid limit: ${String(limit)}. Expected an integer of 0 or more`
    )
  }
  return limit
}

/**
 * MemoryCommitReader lists and searches memories at a commit
 */
export class MemoryCommitReader {
  private config: MemoryConfig
  private projectRoot: string

  constructor(projectRoot: string, config?: Partial<MemoryConfig>) {
    this.projectRoot = projectRoot
    this.config = { ...DEFAULT_MEMORY_CONFIG, ...config }
  }

  /**
   * Resolve a revision to the full ID of its commit
   */
  resolveCommit(at: string): string {
    if (typeof at !== 'string' || at === '') {
      throw new Error('A commit is required: "at" must be a non-empty string')
    }

    let output = ''
    try {
      output = this.git([
        'rev-parse',
        '--verify',
        '--quiet',
        // What follows is never read as an option
        '--end-of-options',
        `${at}^{commit}`,
      ]).toString('utf-8')
    } catch (error) {
      this.checkRepository()
      throw new Error(`Not a commit: ${at}`, { cause: error })
    }

    // git accepts "^HEAD" too, and prints the ID with a "^" before it
    const commitId = output.trim()
    if (!/^[0-9a-f]+$/.test(commitId)) {
      throw new Error(`Not a commit: ${at}`)
    }
    return commitId
  }

  /**
   * List every memory at a commit, by ID and then by path
   */
  list(options: MemoryCommitListOptions): MemoryCommitEntry[] {
    const commitId = this.resolveCommit(options.at)
    const files = this.listFiles(commitId)
    const contents = this.readBlobs(files.map(file => file.blob))

    const entries: MemoryCommitEntry[] = []
    files.forEach(({ path, blob }, i) => {
      const content = contents[i]!
      const frontmatter = parseFrontmatter(content)
      if (!frontmatter) return
      entries.push({
        path,
        blob,
        frontmatter,
        body: bodyAfterFrontmatter(content),
      })
    })

    return entries.sort(compareEntries)
  }

  /**
   * Search the memories at a commit
   *
   * Filters and scores as MemorySearcher does for local memories. Equal
   * scores are ordered by ID and then by path.
   */
  search(query: MemoryCommitSearchQuery): MemoryCommitSearchResult[] {
    checkStatuses(query.statuses)
    const limit = checkLimit(query.limit)

    return this.list({ at: query.at })
      .filter(entry => matchesQuery(entry.frontmatter, query))
      .map(entry => ({
        entry,
        score: relevanceScore(entry.frontmatter, 'local', query),
      }))
      .sort(compareResults)
      .slice(0, limit)
  }

  /**
   * Find the .md files of the memory folder in the tree of a commit
   */
  private listFiles(commitId: string): Array<{ path: string; blob: string }> {
    // Joined first, so a folder is read from the project root as the searcher
    // reads it. git takes the path relative to the current directory.
    const memoryDir =
      relative(this.projectRoot, join(this.projectRoot, this.config.memoryDir))
        .split(sep)
        .join('/') || '.'

    const output = this.git([
      'ls-tree',
      '-r',
      '-z',
      '--full-name',
      commitId,
      '--',
      memoryDir,
    ]).toString('utf-8')

    const files: Array<{ path: string; blob: string }> = []
    for (const record of output.split('\0')) {
      if (!record) continue
      // <mode> SP <type> SP <object ID> TAB <path>
      const tab = record.indexOf('\t')
      const [mode, type, blob] = record.slice(0, tab).split(' ')
      const path = record.slice(tab + 1)
      if (type !== 'blob' || mode === SYMLINK_MODE) continue
      if (!path.endsWith('.md')) continue
      files.push({ path, blob: blob! })
    }
    return files
  }

  /**
   * Read the text of blobs, in the order given, in one git process
   */
  private readBlobs(blobs: string[]): string[] {
    if (blobs.length === 0) return []

    const output = this.git(['cat-file', '--batch'], `${blobs.join('\n')}\n`)

    // For each object: <object ID> SP <type> SP <size> LF <content> LF.
    // The size counts bytes, so the output is cut before it is decoded.
    let offset = 0
    return blobs.map(blob => {
      const headerEnd = output.indexOf('\n', offset)
      const header = output.toString('utf-8', offset, headerEnd)
      const [id, type, size] = header.split(' ')
      if (id !== blob || type !== 'blob') {
        throw new Error(`Cannot read git object ${blob}: ${header}`)
      }
      const start = headerEnd + 1
      const end = start + Number(size)
      offset = end + 1
      return output.toString('utf-8', start, end)
    })
  }

  /**
   * Throw when the project root is not in a git repository
   */
  private checkRepository(): void {
    try {
      this.git(['rev-parse', '--git-dir'])
    } catch (error) {
      const { status, stderr } = error as GitCallError
      if (typeof status !== 'number') throw error
      const detail = stderr?.toString('utf-8').trim()
      throw new Error(
        `Not a git repository: ${this.projectRoot}${detail ? ` (${detail})` : ''}`,
        { cause: error }
      )
    }
  }

  /**
   * Run git in the project root, without a shell
   */
  private git(args: string[], input?: string): Buffer {
    try {
      return execFileSync('git', args, {
        cwd: this.projectRoot,
        // Keeps git from taking locks to refresh its index
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
        input,
        maxBuffer: MAX_GIT_OUTPUT_BYTES,
        stdio: 'pipe',
      })
    } catch (error) {
      const { code } = error as GitCallError
      // Node reports a missing current directory with the same code
      if (code === 'ENOENT') {
        throw new Error(
          existsSync(this.projectRoot)
            ? 'git was not found on the path'
            : `Project root does not exist: ${this.projectRoot}`,
          { cause: error }
        )
      }
      if (code === 'ENOBUFS') {
        throw new Error(
          `The memory folder is too large to read: git gave more than ${MAX_GIT_OUTPUT_BYTES} bytes`,
          { cause: error }
        )
      }
      throw error
    }
  }
}
