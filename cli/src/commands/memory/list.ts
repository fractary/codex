/**
 * Memory list command
 *
 * Lists memory entries using SDK's MemoryReader, by ID.
 */

import { Command } from 'commander'
import { collectStatuses, createReader, fail, parseLimit, printJson, printTable } from './shared.js'

export function memoryListCommand(): Command {
  const cmd = new Command('memory-list')

  cmd
    .description('List memory entries')
    .option('--type <type>', 'Filter by memory type')
    .option('--status <status>', 'Filter by status (can be used multiple times, or a list with commas)', collectStatuses)
    .option('--limit <n>', 'Maximum number of entries to show (default: no limit)')
    .option('--at <commit>', 'Read the entries as they were at a commit')
    .option('--json', 'Output as JSON')
    .action(async (options) => {
      try {
        const result = (await createReader()).list({
          at: options.at,
          memory_type: options.type,
          statuses: options.status,
          limit: parseLimit(options.limit),
        })

        if (options.json) {
          printJson(
            result,
            result.entries.map(({ body: _body, ...entry }) => entry)
          )
        } else {
          printTable(result)
        }
      } catch (error) {
        fail(error)
      }
    })

  return cmd
}
