/**
 * Memory module types
 *
 * TypeScript interfaces for the Codex Memory System (institutional memory).
 * Based on SPEC-00034: Codex Memory System.
 */

/**
 * Supported memory types
 */
export type MemoryType =
  | 'troubleshooting'
  | 'architectural-decision'
  | 'performance'
  | 'pattern'
  | 'integration'
  | 'convention'

/**
 * The memory lifecycle statuses
 */
export const MEMORY_STATUSES = [
  'draft',
  'unverified',
  'verified',
  'deprecated',
] as const

/**
 * Memory lifecycle status
 */
export type MemoryStatus = (typeof MEMORY_STATUSES)[number]

/**
 * Memory type prefix mapping for ID generation
 */
export const MEMORY_TYPE_PREFIXES: Record<MemoryType, string> = {
  'troubleshooting': 'TS',
  'architectural-decision': 'AD',
  'performance': 'PF',
  'pattern': 'PT',
  'integration': 'IN',
  'convention': 'CV',
}

/**
 * Frontmatter schema for memory files
 */
export interface MemoryFrontmatter {
  // Standard codex fields
  title: string
  description: string
  tags?: string[]
  visibility?: 'public' | 'internal' | 'private'
  created: string
  updated?: string
  codex_sync_include?: string[]
  codex_sync_exclude?: string[]

  // Memory-specific fields
  memory_type: MemoryType
  /**
   * MEM-<prefix>-<sequence number>-<slug>, or for a proposal
   * MEM-<prefix>-h<10 hex characters>-<slug>
   */
  memory_id: string
  category?: string
  severity?: 'low' | 'medium' | 'high' | 'critical'
  status: MemoryStatus

  // Search hints
  symptoms?: string[]
  keywords?: string[]

  // Applicability
  agents?: string[]
  phases?: string[]
  languages?: string[]
  frameworks?: string[]

  // Metrics
  success_count?: number
  last_used?: string
  usage_count?: number
  confidence?: number

  // Audit
  last_audited?: string
  deprecated_reason?: string
  superseded_by?: string

  // Origin. The writer stamps these in proposal mode
  origin_writer?: string
  origin_run_id?: string
  origin_step_id?: string

  // Legacy compatibility
  id?: string
  /** Read as memory_type when that is missing and this names a memory type */
  type?: string
  verified?: boolean
  phase?: string
  agent?: string
}

/**
 * Entry in the frontmatter index cache
 */
export interface MemoryIndexEntry {
  file_path: string
  mtime: string
  source: 'local' | string
  frontmatter: MemoryFrontmatter
}

/**
 * Frontmatter index cache structure
 */
export interface MemoryIndex {
  version: number
  built_at: string
  entries: MemoryIndexEntry[]
}

/**
 * Search query parameters
 */
export interface MemorySearchQuery {
  /** Free-text search against symptoms/keywords/description */
  text?: string
  /** Filter by memory type */
  memory_type?: MemoryType
  /** Filter by problem category */
  category?: string
  /** Filter by workflow phase */
  phase?: string
  /** Filter by agent name */
  agent?: string
  /** Filter by tags */
  tags?: string[]
  /** Filter by status */
  status?: MemoryStatus
  /** Filter by any of these statuses. An empty list matches no entry. */
  statuses?: MemoryStatus[]
  /** Maximum results to return (default: 20) */
  limit?: number
}

/**
 * Search result with scoring and source attribution
 */
export interface MemorySearchResult {
  entry: MemoryIndexEntry
  score: number
  source: 'local' | string
  filePath: string
}

/**
 * Memory entry as it was at a git commit
 */
export interface MemoryCommitEntry {
  /** Path of the file in the commit, from the repository root, with forward slashes */
  path: string
  /** Git object ID of the file's content */
  blob: string
  frontmatter: MemoryFrontmatter
  /** Text after the front matter */
  body: string
}

/**
 * Options for listing memories at a commit
 */
export interface MemoryCommitListOptions {
  /** Anything git resolves to a commit: an ID, a branch, a tag, HEAD~1 */
  at: string
}

/**
 * Search query for memories at a commit
 */
export interface MemoryCommitSearchQuery extends MemorySearchQuery {
  /** Anything git resolves to a commit: an ID, a branch, a tag, HEAD~1 */
  at: string
}

/**
 * Search result for a memory at a commit
 */
export interface MemoryCommitSearchResult {
  entry: MemoryCommitEntry
  score: number
}

/**
 * Memory entry as MemoryReader gives it, from the working tree or a commit
 */
export interface MemoryEntry {
  /** The memory_id, else the legacy id. Empty when the entry has neither */
  id: string
  /**
   * Path of the file, with forward slashes. In the working tree it starts at
   * the project root, at a commit at the repository root.
   */
  path: string
  /**
   * Git object ID of the file's content
   *
   * In the working tree it is the SHA-1 of the file's bytes, taken as git does
   * for a blob. It equals git's object ID in a repository with SHA-1 object
   * IDs, when git stores the file as it is, with no filter and no change of
   * line endings.
   */
  hash: string
  /** 'local', or <org>/<project> for a synced entry. At a commit always 'local' */
  source: 'local' | string
  frontmatter: MemoryFrontmatter
  /** Text after the front matter */
  body: string
  /** Relevance score. Set by a search only */
  score?: number
}

/**
 * Result of listing, showing or searching memories with MemoryReader
 */
export interface MemoryReadResult {
  /** Full ID of the commit that was read, null for the working tree */
  commit: string | null
  /** Number of matching entries, before the limit was applied */
  total: number
  entries: MemoryEntry[]
}

/**
 * Options for showing a memory with MemoryReader
 */
export interface MemoryShowOptions {
  /**
   * Anything git resolves to a commit: an ID, a branch, a tag, HEAD~1.
   * Without it the working tree is read, synced memories included.
   */
  at?: string
}

/**
 * Options for listing memories with MemoryReader
 */
export interface MemoryListOptions extends MemoryShowOptions {
  /** Filter by memory type */
  memory_type?: MemoryType
  /** Filter by any of these statuses. An empty list matches no entry. */
  statuses?: MemoryStatus[]
  /** Maximum entries to return (default: no limit). 0 returns none */
  limit?: number
}

/**
 * Search query for MemoryReader. A limit of 0 returns no entries.
 */
export interface MemoryReadQuery extends MemorySearchQuery, MemoryShowOptions {}

/**
 * Which writer, run and step a proposal came from
 */
export interface MemoryProposalOrigin {
  writer: string
  run_id: string
  step_id: string
}

/**
 * Options for writing a memory as a proposal
 *
 * The ID of a proposal is made from its type, its title and its origin, not
 * from the folder. See docs/specs/memory-for-runs.md (MR3).
 */
export interface MemoryProposalOptions {
  origin: MemoryProposalOrigin
  /**
   * Memory folder to write under, in place of the configured one.
   * A relative path is read from the project root.
   */
  dir?: string
  /**
   * Commit whose entries duplicates are checked against. Without it, the
   * working tree is used, as in write() without a proposal.
   */
  at?: string
}

/**
 * Options for writing a memory
 */
export interface MemoryWriteOptions {
  memory_type: MemoryType
  title: string
  description: string
  body: string
  frontmatter: Partial<MemoryFrontmatter>
  template?: string
  /**
   * Write the memory as a proposal: a draft that carries its origin. The front
   * matter can then name no status, origin, count or verified mark.
   */
  proposal?: MemoryProposalOptions
}

/**
 * Result of writing a memory
 */
export interface MemoryWriteResult {
  memory_id: string
  file_path: string
  /**
   * True when nothing was written, because a duplicate was found or the same
   * proposal was already written to that folder
   */
  deduplicated: boolean
  existing_id?: string
  /**
   * Full ID of the commit in which a duplicate was found. Set only when
   * duplicates were checked against a commit.
   */
  existing_commit?: string
}

/**
 * Configuration for memory operations
 */
export interface MemoryConfig {
  /** Root directory for project memories */
  memoryDir: string
  /** Cache directory for index and synced memories */
  cacheDir: string
  /** Glob patterns for synced memory locations */
  syncedMemoryPatterns: string[]
}

/**
 * Default memory configuration
 */
export const DEFAULT_MEMORY_CONFIG: MemoryConfig = {
  memoryDir: '.fractary/codex/memory',
  cacheDir: '.fractary/codex/cache',
  syncedMemoryPatterns: [
    '.fractary/codex/cache/projects/*/*/.fractary/codex/memory/**/*.md',
  ],
}
