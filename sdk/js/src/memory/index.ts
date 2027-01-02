/**
 * Memory module - Institutional memory for Codex
 *
 * Provides memory search, creation, and management capabilities
 * for cross-project knowledge sharing.
 *
 * @example
 * ```typescript
 * import { MemoryCommitReader, MemoryReader, MemorySearcher, MemoryWriter } from '@fractary/codex'
 *
 * // Search for relevant memories
 * const searcher = new MemorySearcher('/path/to/project')
 * const results = searcher.search({
 *   memory_type: 'troubleshooting',
 *   phase: 'build',
 *   text: 'Cannot find module',
 * })
 *
 * // Create a new memory
 * const writer = new MemoryWriter('/path/to/project')
 * const result = writer.write({
 *   memory_type: 'troubleshooting',
 *   title: 'ESM import extension required',
 *   description: 'Node.js ESM requires .js extensions on imports',
 *   body: '# ESM Import Extension\n\n...',
 *   frontmatter: { severity: 'medium', tags: ['esm', 'imports'] },
 * })
 *
 * // Create a proposal: always a draft, stamped with its origin
 * const proposal = writer.write({
 *   memory_type: 'troubleshooting',
 *   title: 'Build needs a clean output folder',
 *   description: 'Old files in the output folder break the build',
 *   body: '# Clean Output Folder\n\n...',
 *   frontmatter: { category: 'build' },
 *   proposal: {
 *     origin: { writer: 'run-writer', run_id: 'run-2f9c', step_id: 'build:test' },
 *     dir: '/path/to/proposals',
 *     at: 'HEAD',
 *   },
 * })
 *
 * // Search the memories as they were at a commit
 * const reader = new MemoryCommitReader('/path/to/project')
 * const atCommit = reader.search({
 *   at: 'HEAD~1',
 *   text: 'Cannot find module',
 *   statuses: ['unverified', 'verified'],
 * })
 *
 * // List, show or search, in the working tree or at a commit
 * const memories = new MemoryReader('/path/to/project')
 * const { commit, total, entries } = memories.list({ at: 'HEAD', limit: 10 })
 * const shown = memories.show('MEM-TS-001-esm-import-extension-required')
 * ```
 */

// Types
export {
  type MemoryType,
  type MemoryStatus,
  type MemoryFrontmatter,
  type MemoryIndex,
  type MemoryIndexEntry,
  type MemorySearchQuery,
  type MemorySearchResult,
  type MemoryWriteOptions,
  type MemoryWriteResult,
  type MemoryProposalOptions,
  type MemoryProposalOrigin,
  type MemoryCommitEntry,
  type MemoryCommitListOptions,
  type MemoryCommitSearchQuery,
  type MemoryCommitSearchResult,
  type MemoryEntry,
  type MemoryListOptions,
  type MemoryShowOptions,
  type MemoryReadQuery,
  type MemoryReadResult,
  type MemoryConfig,
  MEMORY_TYPE_PREFIXES,
  DEFAULT_MEMORY_CONFIG,
} from './types.js'

// Searcher
export { MemorySearcher } from './searcher.js'

// Commit reader
export { MemoryCommitReader } from './commit-reader.js'

// Reader of both
export { MemoryReader } from './reader.js'

// Writer
export { MemoryWriter } from './writer.js'
