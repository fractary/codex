/**
 * Front matter of memory files
 *
 * Shared by the searcher and the commit reader, so that both read an
 * entry in the same way.
 */

import yaml from 'js-yaml'
import { type MemoryFrontmatter } from './types.js'

/**
 * From a first line --- to the next line that starts with ---
 *
 * Any line that starts so closes the block, such as ---- or "--- note".
 * Closing early loses nothing, because the rest is body. Closing late would
 * read text of the body as keys.
 */
const FRONTMATTER_BLOCK = /^---\r?\n(?:([\s\S]*?)\r?\n)??---/

/**
 * Read a plain text as a number, or return null when it has to stay a text
 *
 * Only a text that the writer gives for a number is one. Others, such as
 * 3.10, 007 or 1e5, would not come back the same when the file is written
 * again. Nor would -0, which JSON gives as 0.
 */
function readNumber(text: string): number | null {
  if (!/^-?\d/.test(text)) return null
  const number = Number(text)
  if (!Number.isFinite(number) || Object.is(number, -0)) return null
  const written = yaml.dump(number, { schema: yaml.CORE_SCHEMA }).trimEnd()
  return written === text ? number : null
}

/**
 * What front matter is read with. Only these plain texts are more than a text:
 * null (or nothing), true, false, and the numbers of readNumber. There are no
 * dates and no merge keys.
 *
 * The writer uses the core schema, and the default schema for the origin. Those
 * take more texts for something else, so the writer puts quotes around every
 * text that is read as one here.
 */
const READ_SCHEMA = yaml.FAILSAFE_SCHEMA.extend({
  implicit: [
    new yaml.Type('tag:yaml.org,2002:null', {
      kind: 'scalar',
      resolve: (text: string | null) => !text || text === 'null',
      construct: () => null,
    }),
    new yaml.Type('tag:yaml.org,2002:bool', {
      kind: 'scalar',
      resolve: (text: string | null) => text === 'true' || text === 'false',
      construct: (text: string) => text === 'true',
    }),
    // Under both names, for a value with the tag !!int or !!float
    ...['int', 'float'].map(
      name =>
        new yaml.Type(`tag:yaml.org,2002:${name}`, {
          kind: 'scalar',
          resolve: (text: string | null) => readNumber(text ?? '') !== null,
          construct: readNumber,
        })
    ),
  ],
})

/** Most values taken from one front matter, each use of an alias counted */
export const MAX_VALUES = 100_000

/**
 * Throw when a loaded value holds itself, or is far larger than its text
 *
 * YAML aliases allow both. The stored index is JSON, which cannot hold the
 * first and writes out every use of an alias for the second.
 */
function checkSize(loaded: unknown): void {
  const open: unknown[] = [loaded]
  for (let count = 0; open.length > 0; count++) {
    if (count > MAX_VALUES) throw new Error('Too many values in front matter')
    const value = open.pop()
    if (typeof value !== 'object' || value === null) continue
    for (const item of Object.values(value)) open.push(item)
  }
}

/**
 * A file with front matter, taken apart
 */
export interface FrontmatterParts {
  /** The mapping as YAML gives it, whatever its keys are */
  frontmatter: Record<string, unknown>
  /** Line break after the first --- */
  lineBreak: string
  /** Text between the two --- lines */
  block: string
  /** Everything after the three dashes of the closing line, its end included */
  rest: string
  /** False when the block is not YAML and holds lines that were passed over */
  isWhole: boolean
}

/**
 * Take a file apart, or return null when it has no front matter that is a
 * mapping
 *
 * The values are as YAML gives them, with the few types of READ_SCHEMA.
 */
export function splitFrontmatter(content: string): FrontmatterParts | null {
  const match = content.match(FRONTMATTER_BLOCK)
  if (!match) return null

  const block = match[1] ?? ''
  let loaded: unknown
  let isWhole = true
  try {
    // With its last line break, which a text kept with |+ holds too
    loaded = yaml.load(`${block}\n`, { schema: READ_SCHEMA })
    checkSize(loaded)
  } catch {
    ;({ frontmatter: loaded, isWhole } = readLines(block))
  }
  if (typeof loaded !== 'object' || loaded === null || Array.isArray(loaded)) {
    return null
  }

  return {
    frontmatter: loaded as Record<string, unknown>,
    lineBreak: content.startsWith('---\r\n') ? '\r\n' : '\n',
    block,
    rest: content.slice(match[0].length),
    isWhole,
  }
}

/**
 * Parse YAML frontmatter from a markdown file's content
 *
 * Returns null when the file is not an entry: it has no front matter that is
 * a mapping, or one that names no title and no ID.
 */
export function parseFrontmatter(content: string): MemoryFrontmatter | null {
  const frontmatter = splitFrontmatter(content)?.frontmatter
  if (!frontmatter) return null
  if (!frontmatter.title && !frontmatter.memory_id && !frontmatter.id) {
    return null
  }

  return frontmatter as unknown as MemoryFrontmatter
}

/**
 * Read front matter line by line
 *
 * Only the fallback for text that is not YAML, such as a title with an
 * unquoted ": ". It takes flat keys and simple lists. Its known misreadings
 * are kept, so that such a text is read as it was before YAML was. Only its
 * numbers follow the rule of readNumber.
 *
 * isWhole is false when a line that is not blank and not a comment was taken
 * as no key, value or item.
 */
function readLines(block: string): {
  frontmatter: Record<string, unknown>
  isWhole: boolean
} {
  const frontmatter: Record<string, unknown> = {}
  let isWhole = true

  let currentKey = ''
  let inArray = false
  let arrayValues: string[] = []

  for (const line of block.split('\n')) {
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
      else frontmatter[key] = readNumber(value) ?? value
    } else {
      isWhole = false
    }
  }

  // Final array flush
  if (inArray && currentKey) {
    frontmatter[currentKey] = arrayValues
  }

  return { frontmatter, isWhole }
}

/**
 * Text after the front matter
 *
 * Starts right after the closing line, without the one line break that
 * ends it. Everything else is kept, blank lines included.
 */
export function bodyAfterFrontmatter(content: string): string {
  const match = content.match(FRONTMATTER_BLOCK)
  if (!match) return content
  return content.slice(match[0].length).replace(/^\r?\n/, '')
}
