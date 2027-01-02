/**
 * Memory show command
 *
 * Shows the memory entry with an ID using SDK's MemoryReader.
 */

import { Command } from 'commander'
import chalk from 'chalk'
import yaml from 'js-yaml'
import type { MemoryEntry } from '@fractary/codex'
import { createReader, describeSource, fail, oneLine, printJson } from './shared.js'

function printEntry(entry: MemoryEntry, commit: string | null): void {
  console.log(chalk.bold.cyan(oneLine(entry.id)))
  console.log(`  Path:    ${oneLine(entry.path)}`)
  console.log(`  Hash:    ${entry.hash}`)
  console.log(`  Source:  ${oneLine(entry.source)}`)
  console.log(`  Read at: ${describeSource(commit)}`)
  console.log('')
  console.log(chalk.dim(yaml.dump(entry.frontmatter, { lineWidth: -1 }).trimEnd()))
  console.log('')
  console.log(entry.body.replace(/^(\r?\n)+/, '').trimEnd())
}

export function memoryShowCommand(): Command {
  const cmd = new Command('memory-show')

  cmd
    .description('Show a memory entry by its ID')
    .argument('<id>', 'ID of the entry')
    .option('--at <commit>', 'Read the entry as it was at a commit')
    .option('--json', 'Output as JSON')
    .action(async (id: string, options) => {
      try {
        const result = (await createReader()).show(id, { at: options.at })
        if (result.entries.length === 0) {
          throw new Error(`No memory entry has the ID ${id}`)
        }

        if (options.json) {
          printJson(result)
          return
        }

        // More than one file can have the same ID
        result.entries.forEach((entry, i) => {
          if (i > 0) console.log(`\n${chalk.dim('─'.repeat(60))}\n`)
          printEntry(entry, result.commit)
        })
      } catch (error) {
        fail(error)
      }
    })

  return cmd
}
