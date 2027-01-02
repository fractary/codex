import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MemoryReader, MemorySearcher } from '../../../src/index.js'
import type {
  MemoryListOptions,
  MemoryReadQuery,
  MemoryReadResult,
} from '../../../src/index.js'

const MEMORY_DIR = '.fractary/codex/memory'
const CACHE_DIR = '.fractary/codex/cache'
const INDEX_FILE = `${CACHE_DIR}/memory-index.json`
const SYNCED_DIR = `${CACHE_DIR}/projects/org-a/project-a/${MEMORY_DIR}`

// Settings on each call, so the machine's own configuration has no effect.
const GIT_SETTINGS = [
  'user.name=Test',
  'user.email=test@example.com',
  'commit.gpgsign=false',
  'core.autocrlf=false',
  'init.defaultBranch=main',
].flatMap(setting => ['-c', setting])

describe('memory/reader', () => {
  let root: string
  let reader: MemoryReader

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-reader-'))
    git('init', '-q')
    reader = new MemoryReader(root)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(root, { recursive: true, force: true })
  })

  function git(...args: string[]): string {
    return execFileSync('git', [...GIT_SETTINGS, ...args], {
      cwd: root,
      encoding: 'utf-8',
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: os.devNull,
        GIT_CONFIG_SYSTEM: os.devNull,
      },
    }).trim()
  }

  function commit(): string {
    git('add', '-A')
    git('commit', '-q', '--allow-empty', '-m', 'Change entries')
    return git('rev-parse', 'HEAD')
  }

  function writeFile(relativePath: string, content: string): string {
    const file = path.join(root, relativePath)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, 'utf-8')
    return file
  }

  function entryText(id: string, lines: string[] = [], body = 'Body'): string {
    return ['---', `memory_id: ${id}`, ...lines, '---', '', body, ''].join('\n')
  }

  function writeEntry(id: string, lines: string[] = [], body?: string): string {
    return writeFile(`${MEMORY_DIR}/${id}.md`, entryText(id, lines, body))
  }

  function idsOf(result: MemoryReadResult): string[] {
    return result.entries.map(entry => entry.id)
  }

  // Path and bytes of every file and folder under the root, except .git.
  function snapshot(): Record<string, string> {
    const files: Record<string, string> = {}
    const walk = (dir: string): void => {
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

  describe('files written', () => {
    beforeEach(() => {
      writeEntry('a', ['title: One', 'status: verified'])
      writeEntry('b', ['title: Two'])
      writeFile(`${SYNCED_DIR}/c.md`, entryText('c'))
      writeFile('src/other.txt', 'Other')
      commit()
      writeEntry('b', ['title: Changed'])
    })

    it('should change no file when a commit is read', () => {
      const before = snapshot()

      expect(reader.list({ at: 'HEAD' }).total).toBe(2)
      expect(reader.show('a', { at: 'HEAD' }).total).toBe(1)
      expect(reader.search({ at: 'HEAD', text: 'one' }).total).toBe(2)

      expect(snapshot()).toEqual(before)
      expect(fs.existsSync(path.join(root, INDEX_FILE))).toBe(false)
    })

    it('should leave an index file that exists as it is when a commit is read', () => {
      writeFile(INDEX_FILE, 'not an index')
      const before = snapshot()

      reader.list({ at: 'HEAD' })
      reader.show('a', { at: 'HEAD' })
      reader.search({ at: 'HEAD' })

      expect(snapshot()).toEqual(before)
    })

    it.each<[string, () => MemoryReadResult]>([
      ['list', () => reader.list()],
      ['show', () => reader.show('a')],
      ['search', () => reader.search({ text: 'one' })],
    ])(
      'should write only the index file when %s reads the working tree',
      (_name, read) => {
        const before = snapshot()

        expect(read().total).toBeGreaterThan(0)

        const { [INDEX_FILE]: index, ...others } = snapshot()
        expect(index).toBeDefined()
        expect(others).toEqual(before)
      }
    )
  })

  describe('entries', () => {
    it('should give the same entry from the working tree and from a commit', () => {
      const text = 'é, two bytes for one character'
      const file = writeEntry('a', ['title: One', 'status: draft'], text)
      const at = commit()
      const expected = {
        id: 'a',
        path: `${MEMORY_DIR}/a.md`,
        hash: git('rev-parse', `HEAD:${MEMORY_DIR}/a.md`),
        source: 'local',
        frontmatter: { memory_id: 'a', title: 'One', status: 'draft' },
        body: `\n${text}\n`,
      }
      expect(fs.readFileSync(file).length).not.toBe(
        fs.readFileSync(file, 'utf-8').length
      )

      for (const read of [
        (o: { at?: string }) => reader.list(o),
        (o: { at?: string }) => reader.show('a', o),
      ]) {
        expect(read({})).toEqual({
          commit: null,
          total: 1,
          entries: [expected],
        })
        expect(read({ at })).toEqual({
          commit: at,
          total: 1,
          entries: [expected],
        })
      }
      // 10 for local
      const scored = [{ ...expected, score: 10 }]
      expect(reader.search({}).entries).toEqual(scored)
      expect(reader.search({ at }).entries).toEqual(scored)
    })

    it('should give a working tree hash equal to the blob ID of a commit', () => {
      writeEntry('a', ['title: One'])
      writeEntry('b', [], 'é')
      commit()
      const hashes = (result: MemoryReadResult) =>
        result.entries.map(entry => entry.hash)

      const atHead = hashes(reader.list({ at: 'HEAD' }))
      expect(atHead).toHaveLength(2)
      expect(hashes(reader.list())).toEqual(atHead)
      expect(hashes(reader.search({}))).toEqual(atHead)

      const file = writeEntry('b', [], 'Changed')
      expect(reader.show('b').entries[0]!.hash).toBe(
        git('hash-object', '--no-filters', file)
      )
      expect(hashes(reader.list({ at: 'HEAD' }))).toEqual(atHead)
    })

    it('should give the committed state at a commit, not an edit', () => {
      writeEntry('a', ['title: Committed', 'status: verified'], 'Old')
      writeEntry('gone')
      const at = commit()
      writeEntry('a', ['title: Edited', 'status: draft'], 'New')
      writeEntry('new')
      fs.rmSync(path.join(root, MEMORY_DIR, 'gone.md'))

      const shown = reader.show('a', { at }).entries[0]!
      expect(shown.frontmatter.title).toBe('Committed')
      expect(shown.body).toBe('\nOld\n')
      expect(reader.show('a').entries[0]!.frontmatter.title).toBe('Edited')
      expect(idsOf(reader.list({ at }))).toEqual(['a', 'gone'])
      expect(idsOf(reader.list())).toEqual(['a', 'new'])
      expect(idsOf(reader.search({ at, statuses: ['verified'] }))).toEqual([
        'a',
      ])
    })

    it('should give the full commit ID for any revision', () => {
      writeEntry('a')
      const first = commit()
      commit()

      expect(reader.list({ at: 'HEAD~1' }).commit).toBe(first)
      expect(reader.search({ at: first.slice(0, 10) }).commit).toBe(first)
      expect(reader.show('none', { at: 'HEAD~1' })).toEqual({
        commit: first,
        total: 0,
        entries: [],
      })
    })

    it('should include synced entries in the working tree only', () => {
      writeEntry('a')
      writeFile(`${SYNCED_DIR}/patterns/s.md`, entryText('s'))
      commit()

      const entry = reader.show('s').entries[0]!
      expect(entry.source).toBe('org-a/project-a')
      expect(entry.path).toBe(`${SYNCED_DIR}/patterns/s.md`)
      expect(idsOf(reader.list())).toEqual(['a', 's'])
      // 10 for local, 5 for synced
      expect(reader.search({}).entries.map(e => e.score)).toEqual([10, 5])

      expect(idsOf(reader.list({ at: 'HEAD' }))).toEqual(['a'])
      expect(idsOf(reader.search({ at: 'HEAD' }))).toEqual(['a'])
      expect(reader.show('s', { at: 'HEAD' }).entries).toEqual([])
    })

    it('should read the working tree of a folder that is no git repository', () => {
      writeEntry('a')
      fs.rmSync(path.join(root, '.git'), { recursive: true, force: true })

      expect(reader.list().entries[0]!.hash).toMatch(/^[0-9a-f]{40}$/)
      expect(() => reader.list({ at: 'HEAD' })).toThrow('Not a git repository')
    })

    it('should give paths from the repository root at a commit', () => {
      const file = `packages/one/${MEMORY_DIR}/a.md`
      writeFile(file, entryText('a'))
      commit()

      reader = new MemoryReader(path.join(root, 'packages/one'))
      expect(reader.list().entries[0]!.path).toBe(`${MEMORY_DIR}/a.md`)
      expect(reader.list({ at: 'HEAD' }).entries[0]!.path).toBe(file)
    })

    it('should use the configured memory folder', () => {
      writeEntry('default')
      writeFile('notes/a.md', entryText('custom'))
      commit()

      reader = new MemoryReader(root, { memoryDir: 'notes' })
      expect(idsOf(reader.list())).toEqual(['custom'])
      expect(idsOf(reader.list({ at: 'HEAD' }))).toEqual(['custom'])
    })

    it('should filter and score by the text it returns, not by an old index', () => {
      // The index does not see a change that keeps the modification time
      const time = new Date('2026-01-01T00:00:00Z')
      fs.utimesSync(writeEntry('a', ['status: verified']), time, time)
      reader.list()
      fs.utimesSync(writeEntry('a', ['status: draft']), time, time)
      const indexed = new MemorySearcher(root).search({})[0]!
      expect(indexed.entry.frontmatter.status).toBe('verified')

      expect(reader.list({ statuses: ['verified'] }).entries).toEqual([])
      const entry = reader.search({ statuses: ['draft'] }).entries[0]!
      expect(entry.frontmatter.status).toBe('draft')
      expect(entry.score).toBe(10)
    })

    it('should give the same order whatever order the files are found in', () => {
      for (const name of ['1', '2', '3']) {
        writeFile(`${MEMORY_DIR}/${name}.md`, entryText('same'))
      }
      const expected = ['1', '2', '3'].map(name => `${MEMORY_DIR}/${name}.md`)
      const paths = (result: MemoryReadResult) =>
        result.entries.map(entry => entry.path)
      const search = MemorySearcher.prototype.search
      let isReversed = false
      vi.spyOn(MemorySearcher.prototype, 'search').mockImplementation(function (
        this: MemorySearcher,
        query
      ) {
        const results = search.call(this, query)
        return isReversed ? results.reverse() : results
      })

      for (isReversed of [false, true]) {
        expect(paths(reader.list())).toEqual(expected)
        expect(paths(reader.show('same'))).toEqual(expected)
        expect(paths(reader.search({}))).toEqual(expected)
      }
    })

    it('should leave out an entry whose file is gone when it is read', () => {
      writeEntry('a')
      const file = writeEntry('b')
      const search = MemorySearcher.prototype.search
      vi.spyOn(MemorySearcher.prototype, 'search').mockImplementation(function (
        this: MemorySearcher,
        query
      ) {
        const results = search.call(this, query)
        fs.rmSync(file, { force: true })
        return results
      })

      const result = reader.list()
      expect(idsOf(result)).toEqual(['a'])
      expect(result.total).toBe(1)
    })
  })

  // Each case reads the same entries in both modes.
  describe.each(['working tree', 'commit'])('%s', mode => {
    const list = (options: MemoryListOptions = {}) =>
      reader.list(mode === 'commit' ? { ...options, at: 'HEAD' } : options)
    const search = (query: MemoryReadQuery = {}) =>
      reader.search(mode === 'commit' ? { ...query, at: 'HEAD' } : query)
    const show = (id: string) =>
      reader.show(id, mode === 'commit' ? { at: 'HEAD' } : {})

    it('should give an empty result when there is no entry', () => {
      commit()

      for (const result of [list(), search(), show('a')]) {
        expect(result.total).toBe(0)
        expect(result.entries).toEqual([])
      }
    })

    it('should list by ID and then by path, by code units', () => {
      const ids = ['b', 'B', 'é', 'same', 'same', 'a']
      ids.forEach((id, i) =>
        writeFile(`${MEMORY_DIR}/${9 - i}.md`, entryText(id))
      )
      commit()

      const order = list().entries.map(e => [e.id, path.basename(e.path)])
      expect(order).toEqual([
        ['B', '8.md'],
        ['a', '4.md'],
        ['b', '9.md'],
        ['same', '5.md'],
        ['same', '6.md'],
        ['é', '7.md'],
      ])
    })

    it('should search by score, and order ties by ID and then by path', () => {
      const files: Array<[string, string, number]> = [
        ['1.md', 'd', 0],
        ['2.md', 'same', 0],
        ['x/1.md', 'same', 0],
        ['3.md', 'c', 0],
        ['4.md', 'z', 5],
        ['5.md', 'y', 7],
      ]
      for (const [name, id, count] of files) {
        writeFile(
          `${MEMORY_DIR}/${name}`,
          entryText(id, [`success_count: ${count}`])
        )
      }
      commit()

      const result = search()
      expect(idsOf(result)).toEqual(['y', 'z', 'c', 'd', 'same', 'same'])
      expect(result.entries.map(e => e.score)).toEqual([24, 20, 10, 10, 10, 10])
      expect(result.entries.slice(-2).map(e => e.path)).toEqual([
        `${MEMORY_DIR}/2.md`,
        `${MEMORY_DIR}/x/1.md`,
      ])
      expect(search()).toEqual(result)
    })

    it('should show every entry with exactly the ID', () => {
      writeEntry('same', ['title: First'])
      writeFile(`${MEMORY_DIR}/x/other.md`, entryText('same', ['title: Two']))
      writeEntry('same-not')
      commit()

      const result = show('same')
      expect(result.total).toBe(2)
      expect(result.entries.map(e => e.frontmatter.title)).toEqual([
        'First',
        'Two',
      ])
      expect(result.entries[0]).not.toHaveProperty('score')
      expect(show('sam').entries).toEqual([])
      expect(show('SAME').entries).toEqual([])
    })

    it('should read the legacy id, and give an empty ID when there is none', () => {
      writeFile(
        `${MEMORY_DIR}/1.md`,
        '---\nid: old\ntype: pattern\nstatus: verified\n---\nText'
      )
      writeFile(`${MEMORY_DIR}/2.md`, '---\nmemory_id: new\nid: old\n---\n')
      writeFile(`${MEMORY_DIR}/3.md`, '---\ntitle: No ID\n---\n')
      commit()

      expect(idsOf(list())).toEqual(['', 'new', 'old'])
      expect(show('old').entries.map(e => e.body)).toEqual(['Text'])
      expect(idsOf(list({ memory_type: 'pattern' }))).toEqual(['old'])
    })

    describe('filters', () => {
      beforeEach(() => {
        writeEntry('a', ['status: draft', 'memory_type: pattern'])
        writeEntry('b', [
          'status: unverified',
          'memory_type: pattern',
          'category: build',
          'phases: [build]',
          'agents: [builder]',
          'tags: [one, two]',
        ])
        writeEntry('c', ['status: verified', 'memory_type: convention'])
        writeEntry('d', ['status: deprecated'])
        writeEntry('e')
        commit()
      })

      it('should return every status when none is named', () => {
        expect(idsOf(list())).toEqual(['a', 'b', 'c', 'd', 'e'])
        expect(search().total).toBe(5)
      })

      it('should filter by statuses and by type', () => {
        expect(idsOf(list({ statuses: ['verified', 'unverified'] }))).toEqual([
          'b',
          'c',
        ])
        expect(idsOf(search({ statuses: ['draft'] }))).toEqual(['a'])
        expect(idsOf(list({ memory_type: 'pattern' }))).toEqual(['a', 'b'])
        expect(
          idsOf(list({ memory_type: 'pattern', statuses: ['draft'] }))
        ).toEqual(['a'])
      })

      it('should match no entry when the list of statuses is empty', () => {
        expect(list({ statuses: [] }).total).toBe(0)
        expect(search({ statuses: [] }).total).toBe(0)
      })

      it.each<MemoryReadQuery>([
        { category: 'build' },
        { phase: 'build' },
        { agent: 'builder' },
        { tags: ['two', 'three'] },
        { status: 'unverified' },
      ])('should search with the filter %j', query => {
        expect(idsOf(search(query))).toEqual(['b'])
      })
    })

    describe('limit', () => {
      beforeEach(() => {
        for (let i = 10; i < 35; i++) writeEntry(`e${i}`)
        commit()
      })

      it('should list all and search 20 when there is no limit', () => {
        expect(list().entries).toHaveLength(25)
        expect(search().entries).toHaveLength(20)
        expect(search().total).toBe(25)
      })

      it('should cut after sorting and give the total before the cut', () => {
        for (const result of [list({ limit: 2 }), search({ limit: 2 })]) {
          expect(idsOf(result)).toEqual(['e10', 'e11'])
          expect(result.total).toBe(25)
        }
        expect(search({ limit: 100 }).entries).toHaveLength(25)
      })

      it('should return no entries and the total when the limit is 0', () => {
        for (const result of [list({ limit: 0 }), search({ limit: 0 })]) {
          expect(result.entries).toEqual([])
          expect(result.total).toBe(25)
        }
      })
    })
  })

  describe('errors', () => {
    it.each([-1, 1.5, NaN, Infinity, '5', null])(
      'should throw when the limit is %s',
      value => {
        const limit = value as number
        const message = `Invalid limit: ${value}. Expected an integer of 0 or more`

        expect(() => reader.list({ limit })).toThrow(message)
        expect(() => reader.search({ limit })).toThrow(message)
      }
    )

    it('should throw for a status that does not exist', () => {
      const message =
        'Invalid status: "kept". Expected one of: draft, unverified, verified, deprecated'
      const statuses = ['verified', 'kept'] as never

      expect(() => reader.list({ statuses })).toThrow(message)
      expect(() => reader.search({ statuses })).toThrow(message)
      expect(() => reader.search({ status: 'kept' as never })).toThrow(message)
      for (const item of ['', null, undefined, 5]) {
        expect(() => reader.list({ statuses: [item] as never })).toThrow(
          'Invalid status'
        )
      }
    })

    it('should throw when statuses is not a list', () => {
      const statuses = 'verified' as never

      expect(() => reader.list({ statuses })).toThrow(
        'Invalid statuses: verified. Expected a list of statuses'
      )
      expect(() => reader.search({ statuses })).toThrow('Invalid statuses')
    })

    it.each(['patterns', '', 'toString'])(
      'should throw for the type "%s", which does not exist',
      type => {
        const memory_type = type as never
        const message = `Invalid memory type: "${type}". Expected one of: troubleshooting, architectural-decision, performance, pattern, integration, convention`

        expect(() => reader.list({ memory_type })).toThrow(message)
        expect(() => reader.search({ memory_type })).toThrow(message)
      }
    )

    it.each(['', undefined, null, 5])('should throw for the ID %j', id => {
      expect(() => reader.show(id as string)).toThrow('An ID is required')
    })

    it('should throw for a revision that names no commit', () => {
      writeEntry('a')
      commit()

      expect(() => reader.list({ at: 'unknown' })).toThrow(
        'Not a commit: unknown'
      )
      // Empty is an error, and does not mean the working tree
      expect(() => reader.list({ at: '' })).toThrow('A commit is required')
      expect(() => reader.show('a', { at: '' })).toThrow('A commit is required')
      expect(() => reader.search({ at: '' })).toThrow('A commit is required')
    })
  })
})
