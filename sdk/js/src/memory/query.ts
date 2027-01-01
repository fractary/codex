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
 * Check for a single value that the JSON of the stored index can hold
 */
function isScalar(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'string' || typeof value === 'boolean'
}

/**
 * Check for a single value, a list of them, or no value
 *
 * String() and arithmetic throw on a map with a key such as toString.
 */
function isFlat(value: unknown): boolean {
  const items: unknown[] = Array.isArray(value) ? value : [value]
  return items.every(item => (item ?? null) === null || isScalar(item))
}

/**
 * A field as a text, empty when it has no value or is not flat. An empty list
 * gives an empty text too.
 */
export function textOf(field: unknown): string {
  return isFlat(field) ? String(field ?? '') : ''
}

/**
 * An item of a list as the text it is compared as, or null when it has none
 *
 * YAML reads an item such as 404 as a number, and an item such as
 * "Error: no module" as a map with one key. Both have their text. So has
 * "TypeError:", a key with no value. A key that holds a list or a map has no
 * text, because its text in the file is not known.
 */
export function itemText(item: unknown): string | null {
  if (isScalar(item)) return String(item)
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    return null
  }
  const pairs = Object.entries(item)
  if (pairs.length !== 1) return null
  const [key, value] = pairs[0]!
  if (value === null) return `${key}:`
  return isScalar(value) ? `${key}: ${String(value)}` : null
}

/**
 * The texts of a list, none when the field is not a list
 */
function textsOf(field: unknown): string[] {
  if (!Array.isArray(field)) return []
  return field.map(itemText).filter(text => text !== null)
}

/**
 * Type of an entry. An old entry may have only the legacy key type, which
 * counts when it names a memory type.
 */
export function memoryTypeOf(fm: MemoryFrontmatter): MemoryType | undefined {
  if (textOf(fm.memory_type) !== '') return fm.memory_type
  return (Object.keys(MEMORY_TYPE_PREFIXES) as MemoryType[]).find(
    type => type === fm.type
  )
}

/**
 * Check if a field holds a value
 *
 * The parser can give any value where a list is expected. One that is not a
 * list holds nothing, but a text holds each part of itself.
 */
function holds(field: unknown, value: string): boolean {
  if (typeof field === 'string') return field.includes(value)
  return textsOf(field).includes(value)
}

/**
 * Check if a list field holds a value, or the legacy field for a single value
 * is that value when there is no list
 */
function holdsOrIs(list: unknown, single: unknown, value: string): boolean {
  return list ? holds(list, value) : single === value
}

/**
 * Success count for the score, 0 when it is not a number
 */
function successCountOf(fm: MemoryFrontmatter): number {
  return isFlat(fm.success_count) ? Number(fm.success_count) || 0 : 0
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
  return textsOf(field).map(text => text.toLowerCase())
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
  if (query.phase && !holdsOrIs(fm.phases, fm.phase, query.phase)) return false
  if (query.agent && !holdsOrIs(fm.agents, fm.agent, query.agent)) return false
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
  score += Math.min(successCountOf(fm) * 2, 40)

  // Verified status bonus (10 points)
  if (fm.status === 'verified' || fm.verified === true) {
    score += 10
  }

  // Agent match boost (20 points)
  if (query.agent && holdsOrIs(fm.agents, fm.agent, query.agent)) {
    score += 20
  }

  // Phase match boost (10 points)
  if (query.phase && holdsOrIs(fm.phases, fm.phase, query.phase)) {
    score += 10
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
