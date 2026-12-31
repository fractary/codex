/**
 * Front matter of memory files
 *
 * Shared by the searcher and the commit reader, so that both read an
 * entry in the same way.
 */

import { type MemoryFrontmatter } from './types.js'

const FRONTMATTER_BLOCK = /^---\r?\n([\s\S]*?)\r?\n---/

/**
 * Parse YAML frontmatter from a markdown file's content
 *
 * Extracts the YAML block between --- delimiters without
 * requiring a full YAML parser (simple key-value extraction).
 */
export function parseFrontmatter(content: string): MemoryFrontmatter | null {
  const match = content.match(FRONTMATTER_BLOCK)
  if (!match) return null

  const yaml = match[1]!
  const frontmatter: Record<string, unknown> = {}

  let currentKey = ''
  let inArray = false
  let arrayValues: string[] = []

  for (const line of yaml.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    // Array item
    if (trimmed.startsWith('- ') && inArray) {
      let value = trimmed.slice(2).trim()
      // Strip quotes
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1)
      }
      arrayValues.push(value)
      continue
    }

    // If we were collecting an array, save it
    if (inArray && currentKey) {
      frontmatter[currentKey] = arrayValues
      inArray = false
      arrayValues = []
      currentKey = ''
    }

    // Key-value pair
    const kvMatch = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/)
    if (kvMatch) {
      const key = kvMatch[1]!
      let value = kvMatch[2]!.trim()

      if (value === '' || value === '[]') {
        // Could be start of array block or empty value
        // Peek: if next meaningful line starts with -, it's an array
        currentKey = key
        inArray = true
        arrayValues = []
        if (value === '[]') {
          frontmatter[key] = []
          inArray = false
          currentKey = ''
        }
        continue
      }

      // Strip quotes
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1)
      }

      // Parse booleans and numbers
      if (value === 'true') frontmatter[key] = true
      else if (value === 'false') frontmatter[key] = false
      else if (value === 'null') frontmatter[key] = null
      else if (/^-?\d+$/.test(value)) frontmatter[key] = parseInt(value, 10)
      else if (/^-?\d+\.\d+$/.test(value)) frontmatter[key] = parseFloat(value)
      else frontmatter[key] = value
    }
  }

  // Final array flush
  if (inArray && currentKey) {
    frontmatter[currentKey] = arrayValues
  }

  if (!frontmatter.title && !frontmatter.memory_id && !frontmatter.id) {
    return null
  }

  return frontmatter as unknown as MemoryFrontmatter
}

/**
 * Text after the front matter
 *
 * Starts right after the closing ---, without the one line break that
 * ends that line. Everything else is kept, blank lines included.
 */
export function bodyAfterFrontmatter(content: string): string {
  const match = content.match(FRONTMATTER_BLOCK)
  if (!match) return content
  return content.slice(match[0].length).replace(/^\r?\n/, '')
}
