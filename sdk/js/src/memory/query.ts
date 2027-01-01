/**
 * Filter and score of a memory search
 *
 * Shared by the searcher and the commit reader, so that the same query
 * gives the same entries and scores in both.
 */

import {
  type MemoryFrontmatter,
  type MemorySearchQuery,
  type MemoryType,
  MEMORY_TYPE_PREFIXES,
} from './types.js'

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
 * Type of an entry. An old entry may have only the legacy key type, which
 * counts when it names a memory type.
 *
 * A key with no value is parsed as an empty list, which String() turns into
 * an empty text.
 */
export function memoryTypeOf(fm: MemoryFrontmatter): MemoryType | undefined {
  if (String(fm.memory_type ?? '') !== '') return fm.memory_type
  return (Object.keys(MEMORY_TYPE_PREFIXES) as MemoryType[]).find(
    type => type === fm.type
  )
}

/**
 * Check if a field holds a value
 *
 * The parser can give a number or a boolean where a list is expected. Those
 * hold nothing. A text holds each part of itself.
 */
function holds(field: unknown, value: string): boolean {
  if (typeof field !== 'string' && !Array.isArray(field)) return false
  return field.includes(value)
}

/**
 * A field as a lower-case text, empty when it is not a text
 */
function lowerText(field: unknown): string {
  return typeof field === 'string' ? field.toLowerCase() : ''
}

/**
 * The texts of a list in lower case, none when the field is not a list
 */
function lowerTexts(field: unknown): string[] {
  if (!Array.isArray(field)) return []
  return field
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.toLowerCase())
}

/**
 * Check an entry against the filters of a query
 */
export function matchesQuery(
  fm: MemoryFrontmatter,
  query: MemorySearchQuery
): boolean {
  if (query.memory_type && memoryTypeOf(fm) !== query.memory_type) return false
  if (query.category && fm.category !== query.category) return false
  if (query.phase) {
    const phases = fm.phases || (fm.phase ? [fm.phase] : [])
    if (!holds(phases, query.phase)) return false
  }
  if (query.agent) {
    const agents = fm.agents || (fm.agent ? [fm.agent] : [])
    if (!holds(agents, query.agent)) return false
  }
  if (query.tags && query.tags.length > 0) {
    if (!query.tags.some(t => holds(fm.tags, t))) return false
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
    if (holds(agents, query.agent)) {
      score += 20
    }
  }

  // Phase match boost (10 points)
  if (query.phase) {
    const phases = fm.phases || (fm.phase ? [fm.phase] : [])
    if (holds(phases, query.phase)) {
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
      lowerTexts(fm.symptoms).some(
        s => s.includes(queryLower) || queryLower.includes(s)
      )
    ) {
      score += 15
    }

    // Keyword match (5 points)
    if (lowerTexts(fm.keywords).some(k => queryLower.includes(k))) {
      score += 5
    }

    // Description match (8 points)
    if (lowerText(fm.description).includes(queryLower)) {
      score += 8
    }

    // Title match (5 points)
    if (lowerText(fm.title).includes(queryLower)) {
      score += 5
    }
  }

  return score
}
