/**
 * Temporary git repository with memory entries, for the tests of the memory tools
 */

import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

export const MEMORY = '.fractary/codex/memory'
export const CACHE = '.fractary/codex/cache'
export const SYNCED = `${CACHE}/projects/testorg/other/${MEMORY}`
export const INDEX = `${CACHE}/memory-index.json`

export const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_SYSTEM: os.devNull,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
}

export function entry(id: string, title: string, status: string, body: string): string {
  return [
    '---', `memory_id: ${id}`, `title: ${title}`, 'memory_type: troubleshooting',
    `status: ${status}`, 'tags: [build]', '---', '', body, '',
  ].join('\n')
}

export interface MemoryProject {
  root: string
  /** ID of the commit that holds the entries */
  commit: string
  git: (...args: string[]) => string
  write: (file: string, content: string) => void
  /** Path and bytes of every file and folder, except .git */
  snapshot: () => Record<string, string>
  remove: () => void
}

/**
 * Create a repository with two entries and a synced one, all committed
 */
export function createMemoryProject(): MemoryProject {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'memory-tools-')))

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf-8', stdio: 'pipe', env: ENV }).trim()

  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), content)
  }

  const snapshot = () => {
    const files: Record<string, string> = {}
    const walk = (dir: string) => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name)
        const name = path.relative(root, full).split(path.sep).join('/')
        if (name === '.git') continue
        if (item.isDirectory()) {
          files[name] = 'folder'
          walk(full)
        } else {
          files[name] = fs.readFileSync(full).toString('base64')
        }
      }
    }
    walk(root)
    return files
  }

  git('init', '--quiet', '--initial-branch=main')
  write(`${MEMORY}/a.md`, entry('MEM-A', 'Clean output', 'verified', 'Committed body'))
  write(`${MEMORY}/b.md`, entry('MEM-B', 'Stale cache', 'draft', 'Second body'))
  write(`${SYNCED}/s.md`, entry('MEM-S', 'Synced entry', 'unverified', 'Synced body'))
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Entries')

  return {
    root,
    commit: git('rev-parse', 'HEAD'),
    git,
    write,
    snapshot,
    remove: () => fs.rmSync(root, { recursive: true, force: true }),
  }
}
