import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MemoryCommitReader } from '../../../src/memory/commit-reader.js'
import { MemorySearcher } from '../../../src/memory/searcher.js'
import { MemoryWriter } from '../../../src/memory/writer.js'
import type {
  MemoryFrontmatter,
  MemorySearchQuery,
  MemoryStatus,
} from '../../../src/memory/types.js'

const MEMORY_DIR = '.fractary/codex/memory'
const CACHE_DIR = '.fractary/codex/cache'

// Settings on each call, so the machine's own configuration has no effect.
const GIT_SETTINGS = [
  'user.name=Test',
  'user.email=test@example.com',
  'commit.gpgsign=false',
  'core.autocrlf=false',
  'init.defaultBranch=main',
].flatMap(setting => ['-c', setting])

const ALL: MemoryStatus[] = ['draft', 'unverified', 'verified', 'deprecated']

const NOT_LISTS: Array<[string, unknown]> = [
  ['a text', 'unverified'],
  ['an object', {}],
  ['a number', 5],
  ['null', null],
]

const NOT_A_LIST = /Expected a list of statuses/

interface Found {
  frontmatter: MemoryFrontmatter
  score: number
}

describe('memory/statuses', () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-statuses-'))
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  function git(...args: string[]): void {
    execFileSync('git', [...GIT_SETTINGS, ...args], {
      cwd: root,
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: os.devNull,
        GIT_CONFIG_SYSTEM: os.devNull,
      },
    })
  }

  function commitAll(): void {
    git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '--allow-empty', '-m', 'Add entries')
  }

  function writeEntry(id: string, lines: string[] = [], folder = ''): void {
    const file = path.join(
      root,
      folder,
      MEMORY_DIR,
      'troubleshooting',
      `${id}.md`
    )
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      ['---', `memory_id: ${id}`, ...lines, '---', '', 'Body', ''].join('\n'),
      'utf-8'
    )
  }

  // One entry for each status, named after it.
  function writeAll(): void {
    for (const status of ALL) writeEntry(status, [`status: ${status}`])
  }

  function searchFiles(query: MemorySearchQuery): Found[] {
    return new MemorySearcher(root)
      .search(query)
      .map(r => ({ frontmatter: r.entry.frontmatter, score: r.score }))
  }

  function searchCommit(query: MemorySearchQuery): Found[] {
    return new MemoryCommitReader(root)
      .search({ ...query, at: 'HEAD' })
      .map(r => ({ frontmatter: r.entry.frontmatter, score: r.score }))
  }

  describe.each([
    { name: 'MemorySearcher', search: searchFiles, ready: () => {} },
    { name: 'MemoryCommitReader', search: searchCommit, ready: commitAll },
  ])('$name', ({ search, ready }) => {
    // Sorted, because the searcher does not order equal scores by ID.
    function ids(query: MemorySearchQuery = {}): string[] {
      return search(query)
        .map(r => r.frontmatter.memory_id)
        .sort()
    }

    it('should return no draft and no deprecated entry for unverified and verified', () => {
      writeAll()
      ready()
      expect(ids({ statuses: ['unverified', 'verified'] })).toEqual([
        'unverified',
        'verified',
      ])
    })

    it('should return every status without the list', () => {
      writeAll()
      writeEntry('none')
      ready()
      const every = [...ALL, 'none'].sort()
      expect(ids()).toEqual(every)
      expect(ids({ statuses: undefined })).toEqual(every)
    })

    // 'verified' is a part of 'unverified', so this shows whole values count.
    it.each(ALL)('should return only %s for a list of that status', status => {
      writeAll()
      ready()
      expect(ids({ statuses: [status] })).toEqual([status])
    })

    it('should return all four statuses for a list of all four', () => {
      writeAll()
      ready()
      expect(ids({ statuses: ALL })).toEqual([...ALL].sort())
    })

    it('should return nothing for an empty list', () => {
      writeAll()
      writeEntry('none')
      ready()
      expect(ids({ statuses: [] })).toEqual([])
    })

    it('should match no list for an entry with no status or another text', () => {
      writeEntry('none')
      writeEntry('no-value', ['status:'])
      writeEntry('other', ['status: approved'])
      writeEntry('longer', ['status: verified twice'])
      ready()
      expect(ids()).toHaveLength(4)
      expect(ids({ statuses: ALL })).toEqual([])
      expect(
        ids({ statuses: [undefined] as unknown as MemoryStatus[] })
      ).toEqual([])
    })

    it('should let an unknown status in the list match nothing', () => {
      writeAll()
      ready()
      const statuses = ['unknown', 'verified'] as MemoryStatus[]
      expect(ids({ statuses })).toEqual(['verified'])
    })

    it('should need both status and statuses to hold', () => {
      writeAll()
      ready()
      const statuses: MemoryStatus[] = ['unverified', 'verified']
      expect(ids({ status: 'verified', statuses })).toEqual(['verified'])
      expect(ids({ status: 'draft', statuses })).toEqual([])
      expect(ids({ status: 'draft', statuses: [] })).toEqual([])
    })

    it('should combine with another filter', () => {
      writeEntry('a', ['status: verified', 'category: build'])
      writeEntry('b', ['status: verified', 'category: test'])
      writeEntry('c', ['status: draft', 'category: build'])
      ready()
      expect(ids({ statuses: ['verified'], category: 'build' })).toEqual(['a'])
    })

    it('should filter before the limit is applied', () => {
      writeEntry('a', ['status: draft', 'success_count: 9'])
      writeEntry('b', ['status: unverified'])
      ready()
      expect(ids({ limit: 1 })).toEqual(['a'])
      expect(ids({ statuses: ['unverified'], limit: 1 })).toEqual(['b'])
    })

    it('should leave the scores as they are', () => {
      writeEntry('a', ['status: verified', 'title: Slow build'])
      writeEntry('b', ['status: unverified', 'success_count: 3'])
      writeEntry('c', ['status: draft', 'title: Slow build'])
      ready()
      const scores = (query: MemorySearchQuery): Record<string, number> =>
        Object.fromEntries(
          search(query).map(r => [r.frontmatter.memory_id, r.score])
        )

      // 10 for local; 10 for verified and 5 for the title; 3 * 2; 5
      expect(scores({ text: 'slow build' })).toEqual({ a: 25, b: 16, c: 15 })
      expect(
        scores({ text: 'slow build', statuses: ['unverified', 'verified'] })
      ).toEqual({ a: 25, b: 16 })
    })

    it.each(NOT_LISTS)('should throw for %s', (_name, value) => {
      writeAll()
      ready()
      const statuses = value as MemoryStatus[]
      expect(() => search({ statuses })).toThrow(NOT_A_LIST)
    })

    // The root is empty here and not a repository.
    it.each(NOT_LISTS)(
      'should throw for %s before anything is read',
      (_name, value) => {
        const statuses = value as MemoryStatus[]
        expect(() => search({ statuses })).toThrow(NOT_A_LIST)
        expect(fs.readdirSync(root)).toEqual([])
      }
    )
  })

  it('should filter synced entries too', () => {
    const project = `${CACHE_DIR}/projects/org-a/project-a`
    for (const status of ALL) {
      writeEntry(`synced-${status}`, [`status: ${status}`], project)
    }
    writeEntry('local-draft', ['status: draft'])
    writeEntry('local-verified', ['status: verified'])

    const results = new MemorySearcher(root).search({
      statuses: ['unverified', 'verified'],
    })
    expect(
      results.map(r => [r.entry.frontmatter.memory_id, r.source]).sort()
    ).toEqual([
      ['local-verified', 'local'],
      ['synced-unverified', 'org-a/project-a'],
      ['synced-verified', 'org-a/project-a'],
    ])
  })

  it('should still count a draft as a duplicate in the writer', () => {
    const writer = new MemoryWriter(root)
    const options = {
      memory_type: 'troubleshooting' as const,
      title: 'Slow build',
      description: 'The build is slow',
      body: 'Body',
      frontmatter: { title: 'Slow build', symptoms: ['slow build'] },
    }

    const first = writer.write(options)
    expect(first.deduplicated).toBe(false)
    expect(
      searchFiles({ statuses: ['draft'] }).map(r => r.frontmatter.memory_id)
    ).toEqual([first.memory_id])

    const second = writer.write(options)
    expect(second.deduplicated).toBe(true)
    expect(second.existing_id).toBe(first.memory_id)
  })
})
