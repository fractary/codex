/**
 * MemoryWriter - Create and update memory entries
 *
 * Handles ID generation, deduplication, file writing, and
 * index cache invalidation.
 *
 * Based on SPEC-00034: Codex Memory System.
 */

import { createHash, randomBytes } from 'crypto'
import {
  readFileSync,
  readdirSync,
  existsSync,
  writeFileSync,
  mkdirSync,
  openSync,
  closeSync,
  fsyncSync,
  linkSync,
  unlinkSync,
} from 'fs'
import { basename, dirname, join, resolve } from 'path'
import yaml from 'js-yaml'
import {
  type MemoryConfig,
  type MemoryType,
  type MemoryFrontmatter,
  type MemoryWriteOptions,
  type MemoryWriteResult,
  type MemoryProposalOptions,
  type MemoryProposalOrigin,
  MEMORY_TYPE_PREFIXES,
  DEFAULT_MEMORY_CONFIG,
} from './types.js'
import { MemorySearcher } from './searcher.js'
import { MemoryCommitReader } from './commit-reader.js'
import { parseFrontmatter } from './frontmatter.js'
import { memoryTypeOf } from './query.js'

/**
 * Sanitize a string for use in filenames
 */
function sanitizeSlug(text: string, maxLength: number = 50): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, maxLength)
}

/**
 * Serialize frontmatter to YAML string
 */
function serializeFrontmatter(fm: Record<string, unknown>): string {
  const lines: string[] = ['---']

  for (const [key, value] of Object.entries(fm)) {
    if (value === undefined || value === null) continue

    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`)
      } else {
        lines.push(`${key}:`)
        for (const item of value) {
          const itemStr = typeof item === 'string' && (item.includes(':') || item.includes('"') || item.includes("'"))
            ? `"${item.replace(/"/g, '\\"')}"`
            : String(item)
          lines.push(`  - ${itemStr}`)
        }
      }
    } else if (typeof value === 'string') {
      // Quote strings that contain special YAML characters
      if (value.includes(':') || value.includes('"') || value.includes("'") || value.includes('\n')) {
        lines.push(`${key}: "${value.replace(/"/g, '\\"')}"`)
      } else {
        lines.push(`${key}: ${value}`)
      }
    } else {
      lines.push(`${key}: ${value}`)
    }
  }

  lines.push('---')
  return lines.join('\n')
}

/**
 * Get the next available sequence number for a memory type
 */
function getNextSequence(typeDir: string, prefix: string): number {
  if (!existsSync(typeDir)) return 1

  let maxSeq = 0
  try {
    const files = readdirSync(typeDir)
    const pattern = new RegExp(`^MEM-${prefix}-(\\d+)-`)
    for (const file of files) {
      const match = file.match(pattern)
      if (match) {
        const seq = parseInt(match[1]!, 10)
        if (seq > maxSeq) maxSeq = seq
      }
    }
  } catch {
    // Directory read error
  }

  return maxSeq + 1
}

/**
 * Check for a list of texts. The parser reads an inline list as one text.
 */
function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/**
 * Calculate similarity between two memories for deduplication
 *
 * A title that is not a text, or symptoms that are not a list of texts, are
 * passed over as if they were missing.
 */
function calculateSimilarity(existing: MemoryFrontmatter, newEntry: Partial<MemoryFrontmatter>): number {
  let score = 0
  let factors = 0

  // Title similarity (Jaccard on words)
  if (existing.title && newEntry.title && typeof existing.title === 'string' && typeof newEntry.title === 'string') {
    const existingWords = new Set(existing.title.toLowerCase().split(/\s+/))
    const newWords = new Set(newEntry.title.toLowerCase().split(/\s+/))
    const intersection = [...existingWords].filter(w => newWords.has(w)).length
    const union = new Set([...existingWords, ...newWords]).size
    score += union > 0 ? intersection / union : 0
    factors++
  }

  // Symptom overlap
  if (isTextList(existing.symptoms) && isTextList(newEntry.symptoms)) {
    const existingSymptoms = new Set(existing.symptoms.map(s => s.toLowerCase()))
    const newSymptoms = new Set(newEntry.symptoms.map(s => s.toLowerCase()))
    const intersection = [...existingSymptoms].filter(s => newSymptoms.has(s)).length
    const union = new Set([...existingSymptoms, ...newSymptoms]).size
    score += union > 0 ? intersection / union : 0
    factors++
  }

  // Category match
  if (existing.category && newEntry.category) {
    score += existing.category === newEntry.category ? 1 : 0
    factors++
  }

  // Memory type match
  const existingType = memoryTypeOf(existing)
  if (existingType && newEntry.memory_type) {
    score += existingType === newEntry.memory_type ? 1 : 0
    factors++
  }

  return factors > 0 ? score / factors : 0
}

/**
 * Keys that the front matter of a proposal cannot name, besides origin_...
 */
const PROPOSAL_REFUSED_KEYS = new Set([
  // The writer sets it
  'status',
  // A proposal holds no count and no verified mark
  'verified',
  'success_count',
  'usage_count',
  'last_used',
  // Given by an option of write(), or set by the writer
  'title',
  'description',
  'memory_type',
  'memory_id',
])

/** Keys that parseFrontmatter reads. It drops a line with any other key */
const READABLE_KEY = /^[a-zA-Z_][a-zA-Z0-9_]*$/

/**
 * Line breaks, and the three other characters at which some YAML readers
 * break a line too (next line, line separator, paragraph separator)
 */
const LINE_BREAK = /[\r\n\u0085\u2028\u2029]/

/**
 * Keys that a search reads as lists. With any other value in one of them, a
 * search can throw
 */
const PROPOSAL_LIST_KEYS = ['symptoms', 'keywords', 'tags', 'agents', 'phases']

/**
 * A proposal after its checks
 */
interface CheckedProposal {
  memory_type: MemoryType
  title: string
  description: string
  body: string
  frontmatter: Record<string, unknown>
  origin: MemoryProposalOrigin
  dir?: string
  at?: string
}

function invalidProposal(reason: string): Error {
  return new Error(`Invalid proposal: ${reason}`)
}

/**
 * Check if the text written for a value, or for an item of a list, holds a
 * line break
 *
 * The serializer turns any value into text, so a list inside a list can hold
 * one too.
 */
function holdsLineBreak(value: unknown): boolean {
  const items: unknown[] = Array.isArray(value) ? value : [value]
  return items.some(item => LINE_BREAK.test(String(item)))
}

/**
 * Throw when a key or a value of a new memory holds a line break
 *
 * The serializer writes a line break as it is, so the text after it would be
 * read as another key, or as the end of the front matter.
 */
function checkMemoryLines({ memory_type, title, description, frontmatter }: MemoryWriteOptions): void {
  for (const [key, value] of Object.entries({ memory_type, title, description })) {
    if (holdsLineBreak(value)) throw new Error(`Invalid memory: ${key} must not hold a line break`)
  }
  for (const [key, value] of Object.entries(frontmatter)) {
    if (LINE_BREAK.test(key)) {
      throw new Error(`Invalid memory: the name of frontmatter key ${JSON.stringify(key)} must not hold a line break`)
    }
    if (holdsLineBreak(value)) {
      throw new Error(`Invalid memory: frontmatter key "${key}" must not hold a line break`)
    }
  }
}

/**
 * Throw when a change of update() could not be read back as the key it names,
 * or holds a line break
 */
function checkChanges(changes: Partial<MemoryFrontmatter>): void {
  for (const [key, value] of Object.entries(changes)) {
    if (!READABLE_KEY.test(key)) {
      throw new Error(`Invalid changes: key ${JSON.stringify(key)} must hold only letters, digits and underscores, and not start with a digit`)
    }
    if (holdsLineBreak(value)) {
      throw new Error(`Invalid changes: key "${key}" must not hold a line break`)
    }
  }
}

/**
 * Check for a key that says which entry this is, or where it came from
 */
function isProtectedKey(key: string): boolean {
  return key === 'memory_id' || key === 'id' || key.startsWith('origin_')
}

/**
 * Throw when a change of update() would change, add or remove a protected key
 *
 * Values are compared as the text that is written for them, because the parser
 * reads some texts as numbers. No value, given for a key that has none, is no
 * change. A list is never the same as a text, though it is written as one.
 */
function checkProtectedKeys(current: Record<string, unknown>, changes: Partial<MemoryFrontmatter>): void {
  for (const [key, value] of Object.entries(changes)) {
    if (!isProtectedKey(key)) continue

    const held = current[key]
    const given: unknown = value
    const isSame = given === undefined || given === null
      ? held === undefined || held === null
      : typeof given !== 'object' && held !== undefined && typeof held !== 'object' && String(given) === String(held)
    if (!isSame) throw new Error(`Invalid changes: key "${key}" cannot be changed`)
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parse a text as it will be read from its file
 *
 * It goes through bytes, because UTF-8 cannot hold every string: half of a
 * surrogate pair is replaced when the file is written.
 */
function readBack(text: string): Record<string, unknown> {
  const parsed = parseFrontmatter(Buffer.from(text, 'utf-8').toString('utf-8'))
  return (parsed ?? {}) as unknown as Record<string, unknown>
}

/**
 * Throw when a YAML reader would read one of the given keys as something else
 *
 * This package reads front matter with js-yaml too (core/metadata/parser.ts),
 * and the block is taken here in the same way. A text that is not YAML passes:
 * that reader then reads no key at all, so no other status either.
 */
function checkYamlReader(text: string, expected: Record<string, string>, prefix: string = ''): void {
  const content = Buffer.from(text, 'utf-8').toString('utf-8').replace(/\r\n/g, '\n')
  const block = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!block) return

  let loaded: unknown
  try {
    loaded = yaml.load(block[1]!)
  } catch {
    return
  }
  if (!isObject(loaded)) return

  for (const [key, value] of Object.entries(expected)) {
    if (loaded[key] !== value) {
      throw invalidProposal(`${prefix}${key} would not be read the same by a YAML reader: ${JSON.stringify(value)}`)
    }
  }
}

function checkOriginValue(key: keyof MemoryProposalOrigin, value: unknown): string {
  if (typeof value !== 'string' || value === '') {
    throw invalidProposal(`origin.${key} must be a non-empty string`)
  }
  if (LINE_BREAK.test(value)) {
    throw invalidProposal(`origin.${key} must not hold a line break`)
  }
  // The parser reads nothing without an ID
  const text = serializeFrontmatter({ memory_id: 'x', [`origin_${key}`]: value })
  if (readBack(text)[`origin_${key}`] !== value) {
    throw invalidProposal(`origin.${key} would not be read back as the same text: ${JSON.stringify(value)}`)
  }
  checkYamlReader(`${serializeFrontmatter({ [key]: value })}\n`, { [key]: value }, 'origin.')
  return value
}

function checkProposalText(key: 'title' | 'description', value: unknown): string {
  if (typeof value !== 'string') throw invalidProposal(`${key} must be a string`)
  if (LINE_BREAK.test(value)) throw invalidProposal(`${key} must not hold a line break`)
  return value
}

function checkProposalFrontmatter(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw invalidProposal('frontmatter must be an object')

  // Copied first, so that what is checked is what is written
  const frontmatter = { ...value }
  for (const [key, field] of Object.entries(frontmatter)) {
    if (!READABLE_KEY.test(key)) {
      throw invalidProposal(`frontmatter key ${JSON.stringify(key)} must hold only letters, digits and underscores, and not start with a digit`)
    }
    if (PROPOSAL_REFUSED_KEYS.has(key) || key.startsWith('origin_')) {
      throw invalidProposal(`frontmatter must not name the key "${key}"`)
    }
    if (holdsLineBreak(field)) {
      throw invalidProposal(`frontmatter key "${key}" must not hold a line break`)
    }
  }
  return frontmatter
}

function checkOptionalText(key: 'dir' | 'at', value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value === '') {
    throw invalidProposal(`${key} must be a non-empty string when it is given`)
  }
  return value
}

/**
 * Check the options of a proposal. Reads and writes no file.
 *
 * The content of a proposal is not trusted. The serializer writes keys and
 * values as they are, so one that holds a line break could add a line that is
 * read as the status or the origin.
 */
function checkProposal(options: MemoryWriteOptions): CheckedProposal {
  const proposal: unknown = options.proposal
  if (!isObject(proposal)) throw invalidProposal('proposal must be an object')
  const given: Partial<Record<keyof MemoryProposalOptions, unknown>> = proposal
  if (!isObject(given.origin)) throw invalidProposal('origin must be an object')
  const origin: MemoryProposalOrigin = {
    writer: checkOriginValue('writer', given.origin.writer),
    run_id: checkOriginValue('run_id', given.origin.run_id),
    step_id: checkOriginValue('step_id', given.origin.step_id),
  }

  // The type becomes the name of a folder
  const { memory_type, body } = options
  if (typeof memory_type !== 'string' || !Object.keys(MEMORY_TYPE_PREFIXES).includes(memory_type)) {
    throw invalidProposal(`unknown memory_type: ${JSON.stringify(memory_type)}`)
  }

  const title = checkProposalText('title', options.title)
  const description = checkProposalText('description', options.description)
  if (typeof body !== 'string') throw invalidProposal('body must be a string')
  if (sanitizeSlug(title) === '') {
    throw invalidProposal('title must hold a letter a-z or a digit')
  }

  return {
    memory_type,
    title,
    description,
    body,
    frontmatter: checkProposalFrontmatter(options.frontmatter),
    origin,
    dir: checkOptionalText('dir', given.dir),
    at: checkOptionalText('at', given.at),
  }
}

/**
 * Make the ID of a proposal: MEM-<prefix>-h<10 hex characters>-<slug>
 *
 * The characters are the start of a hash of the type, the title and the
 * origin, so writers that share no folder give different IDs to different
 * proposals, and the same proposal always gets the same ID. They are hashed as
 * a JSON list, so that two sets of values never give the same text. The h
 * keeps a hash of digits only from being read as a sequence number. See
 * docs/specs/memory-for-runs.md (MR3).
 */
function makeProposalId(proposal: CheckedProposal): string {
  const { memory_type, title, origin } = proposal
  const source = JSON.stringify([memory_type, title, origin.writer, origin.run_id, origin.step_id])
  const hash = createHash('sha256').update(source, 'utf-8').digest('hex').slice(0, 10)
  return `MEM-${MEMORY_TYPE_PREFIXES[memory_type]}-h${hash}-${sanitizeSlug(title)}`
}

/**
 * Make the text of a proposal, and throw unless it is read back as it should
 *
 * The checks of the options should leave nothing that changes the status or
 * the origin. This one looks at the result, in case they missed something.
 */
function buildProposalText(proposal: CheckedProposal, memoryId: string): string {
  const { memory_type, title, description, body, frontmatter, origin } = proposal
  const identity = { memory_type, memory_id: memoryId, status: 'draft' }
  const stamp = {
    origin_writer: origin.writer,
    origin_run_id: origin.run_id,
    origin_step_id: origin.step_id,
  }
  const fullFrontmatter: Record<string, unknown> = {
    title,
    description,
    ...identity,
    created: new Date().toISOString().split('T')[0],
    ...stamp,
    ...frontmatter,
  }
  const text = `${serializeFrontmatter(fullFrontmatter)}\n\n${body}\n`

  const parsed = readBack(text)
  for (const [key, value] of Object.entries({ ...identity, ...stamp })) {
    if (parsed[key] !== value) {
      throw invalidProposal(`${key} would not be read back as the same text: ${JSON.stringify(value)}`)
    }
  }
  for (const key of ['verified', 'success_count', 'usage_count', 'last_used']) {
    if (key in parsed) throw invalidProposal(`the file would hold the key "${key}"`)
  }
  // A search for a text throws on an entry where these are of another type
  for (const [key, value] of Object.entries({ title, description })) {
    if (typeof parsed[key] !== 'string' || parsed[key] === '') {
      throw invalidProposal(`${key} would not be read back as a non-empty text: ${JSON.stringify(value)}`)
    }
  }
  for (const key of PROPOSAL_LIST_KEYS) {
    // The serializer leaves out a key with no value
    const written = frontmatter[key] !== undefined && frontmatter[key] !== null
    if (written && !Array.isArray(parsed[key])) {
      throw invalidProposal(`frontmatter key "${key}" would not be read back as a list`)
    }
  }
  checkYamlReader(text, { ...identity, ...stamp })

  return text
}

/**
 * What linkSync fails with where the file system has no hard links
 */
const NO_HARD_LINK_CODES: ReadonlyArray<string | undefined> = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']

/**
 * Write a new file that is at its path only when it is whole
 *
 * Returns false, and leaves the file as it is, when one is already there.
 *
 * The text is written under a temporary name in the same folder and then
 * linked to the path. A process killed before the link leaves only the
 * temporary file, which nothing reads: its name does not end in .md. Where the
 * file system has no hard links, the file is written in place. See
 * docs/specs/memory-for-runs.md (section 9).
 */
function writeWholeFile(filePath: string, text: string): boolean {
  const random = randomBytes(6).toString('hex')
  const temporary = join(dirname(filePath), `.${basename(filePath)}.${random}.tmp`)
  const fd = openSync(temporary, 'wx')
  try {
    try {
      writeFileSync(fd, text, 'utf-8')
      // On disk before the link, so that the path never leads to a cut text
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    try {
      // Unlike a rename, a link fails when the path is taken: another process
      // may have written the same proposal since the check of the caller
      linkSync(temporary, filePath)
      return true
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code === 'EEXIST') return false
      if (!NO_HARD_LINK_CODES.includes(code)) throw error
    }
  } finally {
    try {
      unlinkSync(temporary)
    } catch {
      // The result of the write says more
    }
  }
  return writeInPlace(filePath, text)
}

/**
 * Write a new file straight to its path
 *
 * Returns false, and leaves the file as it is, when one is already there. A
 * process killed while it writes leaves an empty or cut file.
 */
function writeInPlace(filePath: string, text: string): boolean {
  let fd: number
  try {
    // wx fails when the file exists: another process may have written the
    // same proposal since the check of the caller
    fd = openSync(filePath, 'wx')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
  try {
    try {
      writeFileSync(fd, text, 'utf-8')
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    // A file left empty or cut short would be taken for the first write of
    // the proposal on every retry
    try {
      unlinkSync(filePath)
    } catch {
      // The error of the write says more
    }
    throw error
  }
  return true
}

/**
 * The fields that calculateSimilarity compares, without those of a type that
 * would make it throw
 */
function comparableFields(fm: Partial<Record<keyof MemoryFrontmatter, unknown>>): Partial<MemoryFrontmatter> {
  const { title, symptoms, category } = fm
  return {
    title: typeof title === 'string' ? title : undefined,
    // Two empty lists would score 0, so an empty list is left out
    symptoms: isTextList(symptoms) && symptoms.length > 0 ? symptoms : undefined,
    category: typeof category === 'string' ? category : undefined,
    memory_type: memoryTypeOf(fm as MemoryFrontmatter),
  }
}

/**
 * MemoryWriter handles creating and updating memory entries
 */
export class MemoryWriter {
  private config: MemoryConfig
  private projectRoot: string
  private searcher: MemorySearcher

  constructor(projectRoot: string, config?: Partial<MemoryConfig>) {
    this.projectRoot = projectRoot
    this.config = { ...DEFAULT_MEMORY_CONFIG, ...config }
    this.searcher = new MemorySearcher(projectRoot, config)
  }

  /**
   * Write a new memory entry
   *
   * Handles ID generation, deduplication check, file creation,
   * and index invalidation.
   */
  write(options: MemoryWriteOptions): MemoryWriteResult {
    if (options.proposal !== undefined) return this.writeProposal(options)

    const { memory_type, title, description, body, frontmatter } = options

    // Before the duplicate check, which can write the index file
    checkMemoryLines(options)

    // Check for duplicates
    const dupResult = this.checkDuplicate(frontmatter, memory_type)
    if (dupResult) {
      return {
        memory_id: dupResult.memory_id,
        file_path: dupResult.file_path,
        deduplicated: true,
        existing_id: dupResult.memory_id,
      }
    }

    // Generate ID
    const prefix = MEMORY_TYPE_PREFIXES[memory_type]
    const typeDir = join(this.projectRoot, this.config.memoryDir, memory_type)
    const seq = getNextSequence(typeDir, prefix)
    const slug = sanitizeSlug(title)
    const memoryId = `MEM-${prefix}-${String(seq).padStart(3, '0')}-${slug}`

    // Build full frontmatter
    const fullFrontmatter: Record<string, unknown> = {
      title,
      description,
      memory_type,
      memory_id: memoryId,
      status: 'draft',
      created: new Date().toISOString().split('T')[0],
      verified: false,
      success_count: 0,
      ...frontmatter,
    }

    // Ensure memory_type and memory_id aren't overridden by partial
    fullFrontmatter.memory_type = memory_type
    fullFrontmatter.memory_id = memoryId

    // Build file content
    const fileContent = `${serializeFrontmatter(fullFrontmatter)}\n\n${body}\n`

    // Write file
    const fileName = `${memoryId}.md`
    const filePath = join(typeDir, fileName)

    if (!existsSync(typeDir)) {
      mkdirSync(typeDir, { recursive: true })
    }

    writeFileSync(filePath, fileContent, 'utf-8')

    // Invalidate index cache
    this.searcher.invalidateIndex()

    return {
      memory_id: memoryId,
      file_path: filePath,
      deduplicated: false,
    }
  }

  /**
   * Update an existing memory's frontmatter
   *
   * Throws when a change has a key that would not be read back, or a value
   * that holds a line break.
   *
   * Also throws when a change would change, add or remove the ID (memory_id,
   * or the legacy id) or a key that starts with origin_. The value that the
   * file already holds is accepted. See docs/specs/memory-for-runs.md
   * (section 9).
   */
  update(memoryId: string, changes: Partial<MemoryFrontmatter>): void {
    checkChanges({ ...changes })

    const filePath = this.findMemoryFile(memoryId)
    if (!filePath) {
      throw new Error(`Memory not found: ${memoryId}`)
    }

    const content = readFileSync(filePath, 'utf-8')
    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
    if (!fmMatch) {
      throw new Error(`Invalid memory file format: ${filePath}`)
    }

    // Parse existing frontmatter as simple key-value
    const existingContent = fmMatch[1]!
    const bodyContent = fmMatch[2]

    // Apply changes by reading existing and merging
    const lines = existingContent.split('\n')
    const updatedFm: Record<string, unknown> = {}

    // Parse existing frontmatter line by line
    let currentKey = ''
    let inArray = false
    let arrayValues: string[] = []

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue

      if (trimmed.startsWith('- ') && inArray) {
        let value = trimmed.slice(2).trim()
        if ((value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1)
        }
        arrayValues.push(value)
        continue
      }

      if (inArray && currentKey) {
        updatedFm[currentKey] = arrayValues
        inArray = false
        arrayValues = []
        currentKey = ''
      }

      const kvMatch = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/)
      if (kvMatch) {
        const key = kvMatch[1]!
        let value = kvMatch[2]!.trim()

        if (value === '' || value === '[]') {
          currentKey = key
          inArray = true
          arrayValues = []
          if (value === '[]') {
            updatedFm[key] = []
            inArray = false
            currentKey = ''
          }
          continue
        }

        if ((value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1)
        }

        if (value === 'true') updatedFm[key] = true
        else if (value === 'false') updatedFm[key] = false
        else if (value === 'null') updatedFm[key] = null
        else if (/^-?\d+$/.test(value)) updatedFm[key] = parseInt(value, 10)
        else if (/^-?\d+\.\d+$/.test(value)) updatedFm[key] = parseFloat(value)
        else updatedFm[key] = value
      }
    }

    if (inArray && currentKey) {
      updatedFm[currentKey] = arrayValues
    }

    checkProtectedKeys(updatedFm, { ...changes })

    // Merge changes
    const merged = { ...updatedFm, ...changes, updated: new Date().toISOString().split('T')[0] }

    // Write back
    const newContent = `${serializeFrontmatter(merged)}\n\n${bodyContent}`
    writeFileSync(filePath, newContent, 'utf-8')

    this.searcher.invalidateIndex()
  }

  /**
   * Deprecate a memory
   */
  deprecate(memoryId: string, reason: string, supersededBy?: string): void {
    const changes: Partial<MemoryFrontmatter> = {
      status: 'deprecated',
      deprecated_reason: reason,
    }
    if (supersededBy) {
      changes.superseded_by = supersededBy
    }
    this.update(memoryId, changes)
  }

  /**
   * Check for duplicate memories (>0.95 similarity)
   */
  private checkDuplicate(
    frontmatter: Partial<MemoryFrontmatter>,
    memoryType: MemoryType,
  ): { memory_id: string; file_path: string } | null {
    const results = this.searcher.search({
      memory_type: memoryType,
      category: frontmatter.category,
      limit: 10,
    })

    for (const result of results) {
      const similarity = calculateSimilarity(result.entry.frontmatter, frontmatter)
      if (similarity > 0.95) {
        return {
          memory_id: result.entry.frontmatter.memory_id,
          file_path: result.filePath,
        }
      }
    }

    return null
  }

  /**
   * Write a memory as a proposal
   *
   * The status is always draft and the origin is the one in the proposal
   * option. The ID holds a hash in place of a sequence number, and a file
   * already at its path is the first write of the same proposal: it is left as
   * it is. Where the file system has hard links, a file appears at that path only
   * when it is whole. See docs/specs/memory-for-runs.md (MR2, MR3, section 9).
   */
  private writeProposal(options: MemoryWriteOptions): MemoryWriteResult {
    const proposal = checkProposal(options)
    const { memory_type, dir } = proposal
    const memoryId = makeProposalId(proposal)

    // A refused proposal must not get as far as the duplicate check, which can
    // write the index file.
    const fileContent = buildProposalText(proposal, memoryId)

    const root = dir === undefined
      ? resolve(join(this.projectRoot, this.config.memoryDir))
      : resolve(this.projectRoot, dir)
    const typeDir = join(root, memory_type)
    const filePath = join(typeDir, `${memoryId}.md`)
    const alreadyWritten: MemoryWriteResult = {
      memory_id: memoryId,
      file_path: filePath,
      deduplicated: true,
      existing_id: memoryId,
    }

    // Before the duplicate check, so that a repeat gets the same answer
    // whatever the other entries are
    if (existsSync(filePath)) return alreadyWritten

    const duplicate = this.findProposalDuplicate(memoryId, fileContent, memory_type, proposal.at)
    if (duplicate) return duplicate

    mkdirSync(typeDir, { recursive: true })
    if (!writeWholeFile(filePath, fileContent)) return alreadyWritten

    // With a folder of its own, a proposal changes nothing else in the project
    if (dir === undefined) this.searcher.invalidateIndex()

    return {
      memory_id: memoryId,
      file_path: filePath,
      deduplicated: false,
    }
  }

  /**
   * Find an entry that a proposal duplicates (same ID, or >0.95 similarity)
   *
   * An entry with the ID of the proposal is the same proposal, also when its
   * type or its text was changed since.
   *
   * Unlike checkDuplicate, it compares the title and the type given as options.
   * The proposal is compared as it is read back from its text, because existing
   * entries are read that way: quotes and outer spaces do not come back the same.
   */
  private findProposalDuplicate(
    memoryId: string,
    text: string,
    memory_type: MemoryType,
    at: string | undefined,
  ): MemoryWriteResult | null {
    const candidate = comparableFields(readBack(text))

    let commitId: string | undefined
    let entries: Array<{ frontmatter: MemoryFrontmatter; path: string }>
    if (at === undefined) {
      // Every type, because the type of an entry with the same ID may have
      // been changed since
      entries = this.searcher
        .search({ limit: Number.MAX_SAFE_INTEGER })
        .map(result => ({ frontmatter: result.entry.frontmatter, path: result.filePath }))
    } else {
      const reader = new MemoryCommitReader(this.projectRoot, this.config)
      // Resolved once, so the ID in the result is the commit that was read
      commitId = reader.resolveCommit(at)
      entries = reader.list({ at: commitId })
    }

    // An old entry may have only the legacy id
    const idOf = (fm: MemoryFrontmatter): string => String(fm.memory_id ?? '') || String(fm.id ?? '')
    const isSimilar = (fm: MemoryFrontmatter): boolean => {
      if (memoryTypeOf(fm) !== memory_type) return false
      const existing = comparableFields(fm)
      // With no title to compare, the type alone would make it a duplicate
      if (!existing.title) return false
      return calculateSimilarity(existing as MemoryFrontmatter, candidate) > 0.95
    }

    // The entry with the same ID comes before one that is only similar
    const found =
      entries.find(entry => idOf(entry.frontmatter) === memoryId) ??
      entries.find(entry => isSimilar(entry.frontmatter))
    if (!found) return null

    const existingId = idOf(found.frontmatter)
    return {
      memory_id: existingId,
      file_path: found.path,
      deduplicated: true,
      existing_id: existingId,
      ...(commitId === undefined ? {} : { existing_commit: commitId }),
    }
  }

  /**
   * Find a memory file by its ID
   */
  private findMemoryFile(memoryId: string): string | null {
    const memoryDir = join(this.projectRoot, this.config.memoryDir)
    if (!existsSync(memoryDir)) return null

    const files = findMarkdownFilesRecursive(memoryDir)
    for (const file of files) {
      if (file.includes(memoryId)) return file
    }

    return null
  }
}

/**
 * Recursively find all .md files
 */
function findMarkdownFilesRecursive(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results

  try {
    const entries = readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        results.push(...findMarkdownFilesRecursive(fullPath))
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(fullPath)
      }
    }
  } catch {
    // Permission errors
  }

  return results
}
