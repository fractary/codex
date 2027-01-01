/**
 * MemorySearcher - Cascading search across memory sources
 *
 * Searches project memories first, then expands to synced memories
 * from other projects in the codex cache. Uses a frontmatter index
 * cache for performance.
 *
 * Based on SPEC-00034: Codex Memory System.
 */

import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, mkdirSync, unlinkSync } from 'fs'
import { join, dirname } from 'path'
import {
  type MemoryConfig,
  type MemoryIndex,
  type MemoryIndexEntry,
  type MemorySearchQuery,
  type MemorySearchResult,
  DEFAULT_MEMORY_CONFIG,
} from './types.js'
import { parseFrontmatter } from './frontmatter.js'
import { checkStatuses, matchesQuery, relevanceScore } from './query.js'

/** Version of the index file. An index of another version is rebuilt */
const INDEX_VERSION = 1

/**
 * Check that an item of the stored index has the parts a search reads
 */
function isIndexEntry(entry: unknown): entry is MemoryIndexEntry {
  if (typeof entry !== 'object' || entry === null) return false
  const { file_path, mtime, source, frontmatter } = entry as Partial<MemoryIndexEntry>
  return (
    typeof file_path === 'string' &&
    typeof mtime === 'string' &&
    typeof source === 'string' &&
    typeof frontmatter === 'object' && frontmatter !== null && !Array.isArray(frontmatter)
  )
}

/**
 * Read the stored index, or null when there is none that can be used
 */
function readIndex(indexPath: string): MemoryIndex | null {
  if (!existsSync(indexPath)) return null
  try {
    const index = JSON.parse(readFileSync(indexPath, 'utf-8')) as Partial<MemoryIndex> | null
    if (index?.version !== INDEX_VERSION || !Array.isArray(index.entries)) return null
    if (!index.entries.every(isIndexEntry)) return null
    return index as MemoryIndex
  } catch {
    return null
  }
}

/**
 * Recursively find all .md files in a directory
 */
function findMarkdownFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results

  try {
    const entries = readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        results.push(...findMarkdownFiles(fullPath))
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(fullPath)
      }
    }
  } catch {
    // Permission errors or missing dirs
  }

  return results
}

/**
 * Find synced memory files using configured patterns
 */
function findSyncedMemoryFiles(cacheDir: string): Array<{ path: string; source: string }> {
  const results: Array<{ path: string; source: string }> = []
  const projectsDir = join(cacheDir, 'projects')

  if (!existsSync(projectsDir)) return results

  try {
    // Traverse: projects/{org}/{project}/.fractary/codex/memory/
    const orgs = readdirSync(projectsDir, { withFileTypes: true })
    for (const org of orgs) {
      if (!org.isDirectory()) continue
      const orgDir = join(projectsDir, org.name)
      const projects = readdirSync(orgDir, { withFileTypes: true })
      for (const project of projects) {
        if (!project.isDirectory()) continue
        const memoryDir = join(orgDir, project.name, '.fractary', 'codex', 'memory')
        if (!existsSync(memoryDir)) continue
        const files = findMarkdownFiles(memoryDir)
        const source = `${org.name}/${project.name}`
        for (const file of files) {
          results.push({ path: file, source })
        }
      }
    }
  } catch {
    // Permission errors
  }

  return results
}

/**
 * MemorySearcher provides cascading search across memory sources
 */
export class MemorySearcher {
  private config: MemoryConfig
  private projectRoot: string

  constructor(projectRoot: string, config?: Partial<MemoryConfig>) {
    this.projectRoot = projectRoot
    this.config = { ...DEFAULT_MEMORY_CONFIG, ...config }
  }

  /**
   * Search memories with cascading scope
   *
   * 1. Project memories (highest priority)
   * 2. Synced memories from other projects
   */
  search(query: MemorySearchQuery): MemorySearchResult[] {
    checkStatuses(query.statuses)

    const index = this.loadOrRebuildIndex()

    // Filter by explicit criteria
    let candidates = index.entries.filter(entry => matchesQuery(entry.frontmatter, query))

    // Score candidates
    const scored: MemorySearchResult[] = candidates.map(entry => ({
      entry,
      score: relevanceScore(entry.frontmatter, entry.source, query),
      source: entry.source,
      filePath: entry.file_path,
    }))

    // Sort by score descending
    scored.sort((a, b) => b.score - a.score)

    // Return top N
    const limit = query.limit || 20
    return scored.slice(0, limit)
  }

  /**
   * Load the frontmatter index from cache, or rebuild if stale
   */
  private loadOrRebuildIndex(): MemoryIndex {
    const indexPath = join(this.projectRoot, this.config.cacheDir, 'memory-index.json')

    // Try to load existing index
    const existingIndex = readIndex(indexPath)

    // Check if any memory file was added, changed or removed since
    const memoryDir = join(this.projectRoot, this.config.memoryDir)
    const localFiles = findMarkdownFiles(memoryDir)
    const syncedFiles = findSyncedMemoryFiles(join(this.projectRoot, this.config.cacheDir))

    const needsRebuild = !existingIndex || this.isIndexStale(existingIndex, localFiles, syncedFiles.map(f => f.path))

    if (!needsRebuild && existingIndex) {
      return existingIndex
    }

    // Rebuild index
    return this.rebuildIndex(localFiles, syncedFiles, indexPath)
  }

  /**
   * Check if the index is stale (any source file added, changed or removed)
   */
  private isIndexStale(index: MemoryIndex, localFiles: string[], syncedFilePaths: string[]): boolean {
    const indexTime = new Date(index.built_at).getTime()
    const allFiles = new Set([...localFiles, ...syncedFilePaths])
    const indexedMtimes = new Map(index.entries.map(e => [e.file_path, e.mtime]))

    for (const file of allFiles) {
      try {
        const stat = statSync(file)
        if (stat.mtimeMs > indexTime) return true
        // Added, or changed with an mtime older than the index
        if (stat.mtime.toISOString() !== indexedMtimes.get(file)) return true
      } catch {
        // Removed since the files were listed
        return true
      }
    }

    // Removed
    return [...indexedMtimes.keys()].some(file => !allFiles.has(file))
  }

  /**
   * Rebuild the frontmatter index from all memory sources
   */
  private rebuildIndex(
    localFiles: string[],
    syncedFiles: Array<{ path: string; source: string }>,
    indexPath: string,
  ): MemoryIndex {
    const entries: MemoryIndexEntry[] = []

    // Index local memories
    for (const file of localFiles) {
      const entry = this.indexFile(file, 'local')
      if (entry) entries.push(entry)
    }

    // Index synced memories
    for (const { path, source } of syncedFiles) {
      const entry = this.indexFile(path, source)
      if (entry) entries.push(entry)
    }

    const index: MemoryIndex = {
      version: INDEX_VERSION,
      built_at: new Date().toISOString(),
      entries,
    }

    // Persist to cache
    try {
      const dir = dirname(indexPath)
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }
      writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf-8')
    } catch {
      // Cache write failure is non-fatal
    }

    return index
  }

  /**
   * Index a single memory file by parsing its frontmatter
   */
  private indexFile(filePath: string, source: string): MemoryIndexEntry | null {
    try {
      const content = readFileSync(filePath, 'utf-8')
      const frontmatter = parseFrontmatter(content)
      if (!frontmatter) return null

      const stat = statSync(filePath)

      return {
        file_path: filePath,
        mtime: stat.mtime.toISOString(),
        source,
        frontmatter,
      }
    } catch {
      return null
    }
  }

  /**
   * Invalidate the index cache (call after writing memories)
   */
  invalidateIndex(): void {
    const indexPath = join(this.projectRoot, this.config.cacheDir, 'memory-index.json')
    try {
      if (existsSync(indexPath)) {
        unlinkSync(indexPath)
      }
    } catch {
      // Non-fatal
    }
  }
}
