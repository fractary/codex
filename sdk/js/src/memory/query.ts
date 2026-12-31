/**
 * Filter and score of a memory search
 *
 * Shared by the searcher and the commit reader, so that the same query
 * gives the same entries and scores in both.
 */

import { type MemoryFrontmatter, type MemorySearchQuery } from './types.js'

/**
 * Throw when the statuses of a query are given and are not a list
 *
 * A text has includes() too, and 'unverified' includes 'verified'.
 */
export function checkStatuses(statuses: unknown): void {
  if (statuses !== undefined && !Array.isArray(statuses)) {
    throw new Error(
      `Invalid statuses: ${String(statuses)}. Expected a list of statuses`
    )
  }
}

/**
 * Check an entry against the filters of a query
 */
export function matchesQuery(
  fm: MemoryFrontmatter,
  query: MemorySearchQuery
): boolean {
  if (query.memory_type && fm.memory_type !== query.memory_type) return false
  if (query.category && fm.category !== query.category) return false
  if (query.phase) {
    const phases = fm.phases || (fm.phase ? [fm.phase] : [])
    if (!phases.includes(query.phase)) return false
  }
  if (query.agent) {
    const agents = fm.agents || (fm.agent ? [fm.agent] : [])
    if (!agents.includes(query.agent)) return false
  }
  if (query.tags && query.tags.length > 0) {
    if (!fm.tags || !query.tags.some(t => fm.tags!.includes(t))) return false
  }
  if (query.status && fm.status !== query.status) return false
  if (query.statuses !== undefined) {
    // An entry with no status matches no list
    if (fm.status === undefined || !query.statuses.includes(fm.status)) {
      return false
    }
  }
  return true
}

/**
 * Calculate relevance score for a memory entry
 */
export function relevanceScore(
  fm: MemoryFrontmatter,
  source: 'local' | string,
  query: MemorySearchQuery
): number {
  let score = 0

  // Base score from success count (0-40 points)
  score += Math.min((fm.success_count || 0) * 2, 40)

  // Verified status bonus (10 points)
  if (fm.status === 'verified' || fm.verified === true) {
    score += 10
  }

  // Agent match boost (20 points)
  if (query.agent) {
    const agents = fm.agents || (fm.agent ? [fm.agent] : [])
    if (agents.includes(query.agent)) {
      score += 20
    }
  }

  // Phase match boost (10 points)
  if (query.phase) {
    const phases = fm.phases || (fm.phase ? [fm.phase] : [])
    if (phases.includes(query.phase)) {
      score += 10
    }
  }

  // Source priority (local = 10, synced = 5)
  score += source === 'local' ? 10 : 5

  // Text-based matching against symptoms and keywords
  if (query.text) {
    const queryLower = query.text.toLowerCase()

    // Symptom match (15 points)
    if (
      fm.symptoms &&
      fm.symptoms.some(
        s =>
          s.toLowerCase().includes(queryLower) ||
          queryLower.includes(s.toLowerCase())
      )
    ) {
      score += 15
    }

    // Keyword match (5 points)
    if (
      fm.keywords &&
      fm.keywords.some(k => queryLower.includes(k.toLowerCase()))
    ) {
      score += 5
    }

    // Description match (8 points)
    if (fm.description && fm.description.toLowerCase().includes(queryLower)) {
      score += 8
    }

    // Title match (5 points)
    if (fm.title && fm.title.toLowerCase().includes(queryLower)) {
      score += 5
    }
  }

  return score
}
