/**
 * Memory search command
 *
 * Searches memory entries using SDK's MemoryReader, best score first.
 */

import { Command } from 'commander'
import { collect, collectStatuses, createReader, fail, parseLimit, printJson, printTable } from './shared.js'

export function memorySearchCommand(): Command {
  const cmd = new Command('memory-search')

  cmd
    .description('Search memory entries')
    .option('--text <text>', 'Text that raises the score of entries that match it')
    .option('--type <type>', 'Filter by memory type')
    .option('--category <category>', 'Filter by category')
    .option('--phase <phase>', 'Filter by workflow phase')
    .option('--agent <agent>', 'Filter by agent name')
    .option('--tag <tag>', 'Filter by any of these tags (can be used multiple times)', collect)
    .option('--status <status>', 'Filter by status (can be used multiple times, or a list with commas)', collectStatuses)
    .option('--limit <n>', 'Maximum number of entries to show (default: 20)')
    .option('--at <commit>', 'Read the entries as they were at a commit')
    .option('--json', 'Output as JSON')
    .action(async (options) => {
      try {
        const result = (await createReader()).search({
          at: options.at,
          text: options.text,
          memory_type: options.type,
          category: options.category,
          phase: options.phase,
          agent: options.agent,
          tags: options.tag,
          statuses: options.status,
          limit: parseLimit(options.limit),
        })

        if (options.json) {
          printJson(result)
        } else {
          printTable(result)
        }
      } catch (error) {
        fail(error)
      }
    })

  return cmd
}
