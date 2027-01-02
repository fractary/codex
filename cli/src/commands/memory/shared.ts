/**
 * Options and output that the memory commands share
 */

import chalk from 'chalk'
import type { MemoryEntry, MemoryReader, MemoryReadResult, MemoryStatus } from '@fractary/codex'

const MAX_TITLE_LENGTH = 50

/** Length of a commit ID in a header */
const SHORT_ID_LENGTH = 7

/**
 * Create the reader for the project in the current directory
 *
 * The SDK is loaded when a command runs. With an SDK from before the reader,
 * only the memory commands then fail, and not every command at its start.
 */
export async function createReader(): Promise<MemoryReader> {
  const sdk = await import('@fractary/codex')
  if (typeof sdk.MemoryReader !== 'function') {
    throw new Error('The installed @fractary/codex has no MemoryReader. Update @fractary/codex')
  }
  return new sdk.MemoryReader(process.cwd())
}

/**
 * Collect an option that can be used multiple times
 */
export function collect(value: string, previous: string[] | undefined): string[] {
  return [...(previous ?? []), value]
}

/**
 * Collect statuses, from an option used multiple times or a list with commas.
 * The SDK checks that each one exists.
 */
export function collectStatuses(
  value: string,
  previous: MemoryStatus[] | undefined
): MemoryStatus[] {
  const statuses = value.split(',').map((status) => status.trim())
  return [...(previous ?? []), ...(statuses as MemoryStatus[])]
}

/**
 * Parse the limit strictly. parseInt would read "5x" as 5.
 */
export function parseLimit(text: string | undefined): number | undefined {
  if (text === undefined) return undefined
  if (!/^\d+$/.test(text)) {
    throw new Error(`Invalid limit: ${text}. Expected an integer of 0 or more`)
  }
  return Number(text)
}

/**
 * Print the message of an error and exit
 */
export function fail(error: unknown): never {
  console.error(chalk.red('Error:'), error instanceof Error ? error.message : String(error))
  process.exit(1)
}

/**
 * Print a result as JSON, with the same top-level shape for every command
 */
export function printJson(result: MemoryReadResult, entries: object[] = result.entries): void {
  console.log(JSON.stringify({ commit: result.commit, total: result.total, entries }, null, 2))
}

/**
 * A front matter field on one line. An entry can hold any value, and a line
 * break or a control character would break the output.
 */
export function oneLine(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    return ''
  }
  return String(value).replace(/[\s\p{Cc}]+/gu, ' ').trim()
}

/**
 * Where the entries were read
 */
export function describeSource(commit: string | null): string {
  return commit === null ? 'working tree' : `commit ${commit.slice(0, SHORT_ID_LENGTH)}`
}

function colorStatus(status: string, text: string): string {
  switch (status) {
    case 'verified':
      return chalk.green(text)
    case 'unverified':
      return chalk.yellow(text)
    case 'deprecated':
      return chalk.red(text)
    default:
      return chalk.dim(text)
  }
}

/**
 * Print entries as a table, one line for each. With scores for a search.
 */
export function printTable(result: MemoryReadResult): void {
  const { commit, total, entries } = result
  console.log(chalk.bold(`Memory Entries (${describeSource(commit)})\n`))

  if (total === 0) {
    console.log(chalk.yellow('No memory entries found.'))
    return
  }

  const rows = entries.map((entry) => toRow(entry))
  const withScore = entries.some((entry) => entry.score !== undefined)
  const header = { id: 'ID', status: 'STATUS', type: 'TYPE', title: 'TITLE', score: 'SCORE' }
  const width = (key: keyof typeof header) =>
    Math.max(...[header, ...rows].map((row) => row[key].length))
  const widths = {
    id: width('id'),
    status: width('status'),
    type: width('type'),
    title: width('title'),
    score: width('score'),
  }

  if (rows.length > 0) {
    const score = withScore ? `${header.score.padStart(widths.score)}  ` : ''
    console.log(
      chalk.dim(
        `${score}${header.id.padEnd(widths.id)}  ${header.status.padEnd(widths.status)}  ` +
          `${header.type.padEnd(widths.type)}  ${header.title.padEnd(widths.title)}  PATH`
      )
    )
  }
  for (const row of rows) {
    const score = withScore ? `${row.score.padStart(widths.score)}  ` : ''
    console.log(
      `${score}${chalk.cyan(row.id.padEnd(widths.id))}  ` +
        `${colorStatus(row.status, row.status.padEnd(widths.status))}  ` +
        `${row.type.padEnd(widths.type)}  ${row.title.padEnd(widths.title)}  ${chalk.dim(row.path)}`
    )
  }

  if (entries.length < total) {
    if (rows.length > 0) console.log('')
    console.log(chalk.dim(`Showing ${entries.length} of ${total} entries. Use --limit to see more.`))
  }
}

function toRow(entry: MemoryEntry) {
  const { title, status, memory_type, type } = entry.frontmatter
  const fullTitle = oneLine(title) || '-'
  return {
    id: oneLine(entry.id) || '-',
    status: oneLine(status) || '-',
    type: oneLine(memory_type) || oneLine(type) || '-',
    title:
      fullTitle.length > MAX_TITLE_LENGTH
        ? `${fullTitle.slice(0, MAX_TITLE_LENGTH - 3)}...`
        : fullTitle,
    score: String(entry.score ?? ''),
    path: oneLine(entry.path),
  }
}
