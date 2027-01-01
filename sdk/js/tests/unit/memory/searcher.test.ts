import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MemorySearcher } from '../../../src/memory/searcher.js'
import type {
  MemoryIndex,
  MemorySearchQuery,
  MemorySearchResult,
} from '../../../src/memory/types.js'

const MEMORY_DIR = '.fractary/codex/memory'
const CACHE_DIR = '.fractary/codex/cache'

// Entries get a fixed old mtime, so an index built by a test is always newer.
const OLD = new Date('2020-01-01T00:00:00.000Z')

describe('memory/searcher', () => {
  let root: string
  let searcher: MemorySearcher
  let indexPath: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-search-'))
    searcher = new MemorySearcher(root)
    indexPath = path.join(root, CACHE_DIR, 'memory-index.json')
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  function writeFile(relativePath: string, content: string): string {
    const file = path.join(root, relativePath)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, 'utf-8')
    fs.utimesSync(file, OLD, OLD)
    return file
  }

  function entryText(id: string, lines: string[] = []): string {
    return ['---', `memory_id: ${id}`, ...lines, '---', '', 'Body', ''].join(
      '\n'
    )
  }

  function writeLocal(id: string, lines: string[] = []): string {
    return writeFile(
      `${MEMORY_DIR}/troubleshooting/${id}.md`,
      entryText(id, lines)
    )
  }

  function writeSynced(
    id: string,
    lines: string[] = [],
    source = 'org-a/project-a'
  ): string {
    return writeFile(
      `${CACHE_DIR}/projects/${source}/${MEMORY_DIR}/troubleshooting/${id}.md`,
      entryText(id, lines)
    )
  }

  function idsOf(results: MemorySearchResult[]): string[] {
    return results.map(r => r.entry.frontmatter.memory_id)
  }

  // Sorted, because the order of equal scores is not guaranteed.
  function found(query: MemorySearchQuery = {}): string[] {
    return idsOf(searcher.search(query)).sort()
  }

  function scoreOf(lines: string[], query: MemorySearchQuery = {}): number {
    writeLocal('scored', lines)
    const results = searcher.search(query)
    expect(idsOf(results)).toEqual(['scored'])
    return results[0]!.score
  }

  function readIndex(): MemoryIndex {
    return JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as MemoryIndex
  }

  // Leaves a mark in the stored index. A search that returns the mark has
  // used the stored index; a search that does not has rebuilt it.
  function markIndex(): void {
    const index = readIndex()
    for (const entry of index.entries) entry.frontmatter.category = 'marked'
    fs.writeFileSync(indexPath, JSON.stringify(index), 'utf-8')
  }

  function indexWasReused(): boolean {
    return searcher
      .search({})
      .some(r => r.entry.frontmatter.category === 'marked')
  }

  describe('files found', () => {
    it('should return nothing when the memory folder is missing', () => {
      expect(searcher.search({})).toEqual([])
    })

    it('should find .md files at any depth', () => {
      writeFile(`${MEMORY_DIR}/top.md`, entryText('top'))
      writeFile(`${MEMORY_DIR}/pattern/one.md`, entryText('one'))
      writeFile(`${MEMORY_DIR}/pattern/a/b/deep.md`, entryText('deep'))

      expect(found()).toEqual(['deep', 'one', 'top'])
    })

    it('should ignore files that do not end in .md', () => {
      writeFile(`${MEMORY_DIR}/pattern/a.md`, entryText('a'))
      writeFile(`${MEMORY_DIR}/pattern/b.txt`, entryText('b'))
      writeFile(`${MEMORY_DIR}/pattern/c.mdx`, entryText('c'))
      writeFile(`${MEMORY_DIR}/pattern/d.MD`, entryText('d'))
      writeFile(`${MEMORY_DIR}/pattern/e.md.bak`, entryText('e'))

      expect(found()).toEqual(['a'])
    })

    it('should ignore a file with no front matter', () => {
      writeLocal('a')
      writeFile(`${MEMORY_DIR}/README.md`, '# Notes\n\nNo front matter.\n')

      expect(found()).toEqual(['a'])
    })

    it('should ignore a file with none of title, memory_id and id', () => {
      writeLocal('a')
      writeFile(
        `${MEMORY_DIR}/pattern/b.md`,
        '---\ndescription: No name\nstatus: verified\n---\n'
      )

      expect(found()).toEqual(['a'])
    })

    it('should return source local and the absolute path for a local entry', () => {
      const file = writeLocal('a')

      const [result] = searcher.search({})
      expect(result!.source).toBe('local')
      expect(result!.filePath).toBe(file)
      expect(result!.entry.source).toBe('local')
      expect(result!.entry.file_path).toBe(file)
    })

    it('should find synced entries with <org>/<project> as source', () => {
      const first = writeSynced('a', [], 'org-a/project-a')
      const second = writeSynced('b', [], 'org-b/project-b')

      const results = searcher.search({})
      const bySource = Object.fromEntries(
        results.map(r => [r.source, r.filePath])
      )
      expect(bySource).toEqual({
        'org-a/project-a': first,
        'org-b/project-b': second,
      })
    })

    it('should ignore synced files outside the memory folder of a project', () => {
      writeSynced('a')
      const projects = `${CACHE_DIR}/projects`
      writeFile(`${projects}/stray.md`, entryText('b'))
      writeFile(`${projects}/org-a/stray.md`, entryText('c'))
      writeFile(`${projects}/org-a/project-a/docs/d.md`, entryText('d'))

      expect(found()).toEqual(['a'])
    })

    it('should return both entries when a local and a synced one share an ID', () => {
      writeLocal('same')
      writeSynced('same')

      const results = searcher.search({})
      expect(results.map(r => r.source)).toEqual(['local', 'org-a/project-a'])
    })
  })

  describe('filters', () => {
    it('should filter by memory_type', () => {
      writeLocal('a', ['memory_type: pattern'])
      writeLocal('b', ['memory_type: convention'])
      writeLocal('c')

      expect(found({ memory_type: 'pattern' })).toEqual(['a'])
    })

    it('should not take the type from the folder name', () => {
      writeFile(`${MEMORY_DIR}/pattern/a.md`, entryText('a'))

      expect(found({ memory_type: 'pattern' })).toEqual([])
    })

    it('should filter by category, with case', () => {
      writeLocal('a', ['category: build'])
      writeLocal('b', ['category: Build'])
      writeLocal('c')

      expect(found({ category: 'build' })).toEqual(['a'])
    })

    it('should filter by phase, from phases or from the legacy phase', () => {
      writeLocal('list', ['phases:', '  - build', '  - release'])
      writeLocal('legacy', ['phase: build'])
      writeLocal('other', ['phases:', '  - release'])
      writeLocal('none')

      expect(found({ phase: 'build' })).toEqual(['legacy', 'list'])
    })

    it('should filter by agent, from agents or from the legacy agent', () => {
      writeLocal('list', ['agents:', '  - builder', '  - tester'])
      writeLocal('legacy', ['agent: builder'])
      writeLocal('other', ['agents:', '  - tester'])
      writeLocal('none')

      expect(found({ agent: 'builder' })).toEqual(['legacy', 'list'])
    })

    it('should ignore the legacy keys when the list exists, even if empty', () => {
      writeLocal('a', ['phases: []', 'phase: build'])
      writeLocal('b', ['agents: []', 'agent: builder'])

      expect(found({ phase: 'build' })).toEqual([])
      expect(found({ agent: 'builder' })).toEqual([])
    })

    it('should return entries that have any of the tags', () => {
      writeLocal('a', ['tags:', '  - modules'])
      writeLocal('b', ['tags:', '  - cache', '  - paths'])
      writeLocal('c', ['tags:', '  - other'])
      writeLocal('d')

      expect(found({ tags: ['modules', 'cache'] })).toEqual(['a', 'b'])
      expect(found({ tags: ['mod'] })).toEqual([])
    })

    it('should not filter on an empty list of tags', () => {
      writeLocal('a', ['tags:', '  - modules'])
      writeLocal('b')

      expect(found({ tags: [] })).toEqual(['a', 'b'])
    })

    it('should filter by status', () => {
      writeLocal('a', ['status: verified'])
      writeLocal('b', ['status: draft'])
      writeLocal('c')

      expect(found({ status: 'verified' })).toEqual(['a'])
      expect(found({ status: 'draft' })).toEqual(['b'])
    })

    it('should return every status when the query names none', () => {
      writeLocal('a', ['status: draft'])
      writeLocal('b', ['status: unverified'])
      writeLocal('c', ['status: verified'])
      writeLocal('d', ['status: deprecated'])
      writeLocal('e')

      expect(found()).toEqual(['a', 'b', 'c', 'd', 'e'])
    })

    it('should need every named filter to match', () => {
      const all = {
        type: 'memory_type: pattern',
        category: 'category: build',
        phase: 'phase: build',
        agent: 'agent: builder',
        status: 'status: verified',
      }
      const tags = ['tags:', '  - modules']
      writeLocal('match', [...Object.values(all), ...tags])
      writeLocal('no-tags', Object.values(all))
      for (const key of Object.keys(all)) {
        const rest = Object.entries(all).filter(([k]) => k !== key)
        writeLocal(`no-${key}`, [...rest.map(([, line]) => line), ...tags])
      }

      expect(
        found({
          memory_type: 'pattern',
          category: 'build',
          phase: 'build',
          agent: 'builder',
          tags: ['modules'],
          status: 'verified',
        })
      ).toEqual(['match'])
    })

    it('should not filter by text, which only changes the score', () => {
      writeLocal('a', ['title: Build fails on missing module'])
      writeLocal('b', ['title: Cache is stale'])

      expect(found({ text: 'missing module' })).toEqual(['a', 'b'])
      expect(found({ text: 'matches nothing' })).toEqual(['a', 'b'])
    })

    it('should find an entry that says id and type when no type is named', () => {
      writeFile(
        `${MEMORY_DIR}/pattern/old.md`,
        '---\nid: old\ntype: pattern\n---\n'
      )

      const [result] = searcher.search({})
      expect(result!.entry.frontmatter).toEqual({ id: 'old', type: 'pattern' })
    })

    // type is read as memory_type, as id is accepted for memory_id.
    it('should find an entry that says type in a search for that type', () => {
      writeFile(
        `${MEMORY_DIR}/pattern/old.md`,
        '---\nid: old\ntype: pattern\n---\n'
      )

      const [result] = searcher.search({ memory_type: 'pattern' })
      expect(result!.entry.frontmatter).toEqual({ id: 'old', type: 'pattern' })
      expect(searcher.search({ memory_type: 'convention' })).toEqual([])
    })

    it('should match an inline list by whole items only', () => {
      writeLocal('a', ['tags: [modules, paths]'])

      expect(found({ tags: ['modules'] })).toEqual(['a'])
      expect(found({ tags: ['odul'] })).toEqual([])
      expect(found({ tags: ['modules, paths'] })).toEqual([])
    })

    // YAML reads these items as numbers and booleans.
    it('should match a list item that is no text by its text', () => {
      writeLocal('a', ['tags:', '  - 404', '  - true', '  -'])

      expect(found({ tags: ['404'] })).toEqual(['a'])
      expect(found({ tags: ['true'] })).toEqual(['a'])
      expect(found({ tags: ['null'] })).toEqual([])
    })

    // Expected: a text in a list field is one item, or no list at all.
    it('DEFECT: a text in a list field is matched by any part of itself', () => {
      writeLocal('a', ['tags: modules, paths'])

      expect(found({ tags: ['modules'] })).toEqual(['a'])
      expect(found({ tags: ['odul'] })).toEqual(['a'])
      expect(found({ tags: ['modules, paths'] })).toEqual(['a'])
    })
  })

  describe('score', () => {
    it('should give a local entry 10 and a synced entry 5', () => {
      writeLocal('a')
      writeSynced('b')

      const results = searcher.search({})
      expect(results.map(r => [r.source, r.score])).toEqual([
        ['local', 10],
        ['org-a/project-a', 5],
      ])
    })

    it.each([
      [0, 10],
      [1, 12],
      [19, 48],
      [20, 50],
      [21, 50],
      [500, 50],
    ])('should add 2 per success, at most 40: %i', (count, expected) => {
      expect(scoreOf([`success_count: ${count}`])).toBe(expected)
    })

    // Expected: the documented range is 0-40 points, so no penalty.
    it('DEFECT: a negative success count lowers the score without a limit', () => {
      expect(scoreOf(['success_count: -50'])).toBe(-90)
    })

    it.each([
      ['status: verified', 20],
      ['verified: true', 20],
      ['verified: false', 10],
      ['status: unverified', 10],
      ['status: draft', 10],
      ['status: deprecated', 10],
    ])('should add 10 for a verified entry only: %s', (line, expected) => {
      expect(scoreOf([line])).toBe(expected)
    })

    it('should add the verified bonus once', () => {
      expect(scoreOf(['status: verified', 'verified: true'])).toBe(20)
    })

    it('should add 20 for the agent', () => {
      expect(scoreOf(['agent: builder'], { agent: 'builder' })).toBe(30)
      expect(scoreOf(['agent: builder'])).toBe(10)
    })

    it('should add 10 for the phase', () => {
      expect(scoreOf(['phase: build'], { phase: 'build' })).toBe(20)
      expect(scoreOf(['phase: build'])).toBe(10)
    })

    it('should add 15 when a symptom contains the text', () => {
      const lines = ['symptoms:', '  - Cannot find module at start']
      expect(scoreOf(lines, { text: 'find module' })).toBe(25)
    })

    it('should add 15 when the text contains a symptom', () => {
      const lines = ['symptoms:', '  - find module']
      expect(scoreOf(lines, { text: 'cannot find module at start' })).toBe(25)
    })

    it('should add 15 once when several symptoms match', () => {
      const lines = ['symptoms:', '  - module one', '  - module two']
      expect(scoreOf(lines, { text: 'module' })).toBe(25)
    })

    it('should add 5 when the text contains a keyword, not the reverse', () => {
      const lines = ['keywords:', '  - module path']
      expect(scoreOf(lines, { text: 'wrong module path set' })).toBe(15)
      expect(scoreOf(lines, { text: 'module' })).toBe(10)
    })

    it('should add 8 when the description contains the text', () => {
      const lines = ['description: The build stops early']
      expect(scoreOf(lines, { text: 'build stops' })).toBe(18)
      expect(scoreOf(lines, { text: 'why the build stops early' })).toBe(10)
    })

    it('should add 5 when the title contains the text', () => {
      const lines = ['title: Build fails on missing module']
      expect(scoreOf(lines, { text: 'missing module' })).toBe(15)
      expect(scoreOf(lines, { text: 'module missing' })).toBe(10)
    })

    it('should ignore case in text matches', () => {
      const lines = [
        'title: Missing MODULE',
        'description: A missing Module',
        'symptoms:',
        '  - MISSING module',
        'keywords:',
        '  - MODULE',
      ]
      expect(scoreOf(lines, { text: 'mIsSiNg mOdUlE' })).toBe(43)
    })

    it('should add all terms together', () => {
      const lines = [
        'title: Missing module',
        'description: A missing module',
        'status: verified',
        'success_count: 30',
        'agent: builder',
        'phase: build',
        'symptoms:',
        '  - missing module',
        'keywords:',
        '  - module',
      ]
      const query = { text: 'missing module', agent: 'builder', phase: 'build' }
      // 40 + 10 + 20 + 10 + 10 + 15 + 5 + 8 + 5
      expect(scoreOf(lines, query)).toBe(123)
    })

    // Expected: an empty item matches nothing.
    it('DEFECT: an empty symptom or keyword matches every text', () => {
      const lines = ['symptoms:', '  - ""', 'keywords:', '  - ""']
      expect(scoreOf(lines, { text: 'unrelated' })).toBe(30)
    })

    // The title is read as a number, so it scores nothing.
    it('should return an entry with a title of digits only in a text search', () => {
      writeLocal('a', ['title: 404'])
      writeLocal('b', ['title: Build fails on missing module'])

      const results = searcher.search({ text: 'module' })
      expect(
        results.map(r => [r.entry.frontmatter.memory_id, r.score])
      ).toEqual([
        ['b', 15],
        ['a', 10],
      ])
    })

    // A single value is read as a text, so it scores nothing.
    it.each(['symptoms: no module', 'keywords: module'])(
      'should return an entry with %s in a text search',
      line => {
        expect(scoreOf([line], { text: 'module' })).toBe(10)
      }
    )

    it.each([
      ['symptoms: [no module]', 25],
      ['keywords: [module]', 15],
    ])('should score the items of an inline list: %s', (line, expected) => {
      expect(scoreOf([line], { text: 'module' })).toBe(expected)
    })
  })

  describe('order', () => {
    it('should sort by score, highest first', () => {
      writeLocal('low', ['success_count: 1'])
      writeLocal('high', ['success_count: 9'])
      writeLocal('middle', ['success_count: 5'])
      writeSynced('synced', ['success_count: 9'])

      const results = searcher.search({})
      expect(idsOf(results)).toEqual(['high', 'synced', 'middle', 'low'])
      expect(results.map(r => r.score)).toEqual([28, 23, 20, 12])
    })

    // Equal scores keep the order of the index, which is the order in which
    // the files were read from disk. Only that much is guaranteed.
    it('should keep the order of the index for equal scores', () => {
      for (const id of ['c', 'a', 'd', 'b']) writeLocal(id)

      const results = searcher.search({})
      expect(new Set(results.map(r => r.score))).toEqual(new Set([10]))
      expect(results.map(r => r.filePath)).toEqual(
        readIndex().entries.map(e => e.file_path)
      )

      const index = readIndex()
      index.entries.reverse()
      fs.writeFileSync(indexPath, JSON.stringify(index), 'utf-8')
      expect(idsOf(searcher.search({}))).toEqual(idsOf(results).reverse())
    })

    it('should put a local entry before a synced one of equal score', () => {
      writeSynced('synced-count', ['success_count: 5'])
      writeSynced('synced-verified', ['status: verified'])
      writeLocal('local', ['title: Shared words'])

      const results = searcher.search({ text: 'shared words' })
      expect(results.map(r => r.score)).toEqual([15, 15, 15])
      expect(results.map(r => r.source)).toEqual([
        'local',
        'org-a/project-a',
        'org-a/project-a',
      ])
    })
  })

  describe('limit', () => {
    beforeEach(() => {
      for (let i = 0; i < 25; i++) writeLocal(`m-${i}`, [`success_count: ${i}`])
    })

    it('should return 20 by default', () => {
      expect(searcher.search({})).toHaveLength(20)
    })

    it('should return the best entries up to the limit', () => {
      // Counts of 20 and more tie at the cap, so those five come first in an
      // order that is not guaranteed, and then 19.
      const ids = idsOf(searcher.search({ limit: 6 }))
      expect(ids.slice(0, 5).sort()).toEqual([
        'm-20',
        'm-21',
        'm-22',
        'm-23',
        'm-24',
      ])
      expect(ids.slice(5)).toEqual(['m-19'])
      expect(searcher.search({ limit: 100 })).toHaveLength(25)
    })

    // Expected: no results.
    it('DEFECT: limit 0 returns 20 results', () => {
      expect(searcher.search({ limit: 0 })).toHaveLength(20)
    })

    // Expected: no results, or an error.
    it('DEFECT: a negative limit drops that many from the end', () => {
      expect(searcher.search({ limit: -5 })).toHaveLength(20)
      expect(searcher.search({ limit: -24 })).toHaveLength(1)
    })
  })

  describe('index', () => {
    it('should write the index into the project on the first search', () => {
      expect(fs.readdirSync(root)).toEqual([])

      searcher.search({})

      expect(fs.existsSync(indexPath)).toBe(true)
      expect(readIndex().entries).toEqual([])
    })

    it('should store version, built_at and the entries', () => {
      const file = writeLocal('a', ['title: Missing module'])
      const before = Date.now()
      searcher.search({})
      const after = Date.now()

      const index = readIndex()
      expect(Object.keys(index)).toEqual(['version', 'built_at', 'entries'])
      expect(index.version).toBe(2)
      const builtAt = new Date(index.built_at)
      expect(builtAt.toISOString()).toBe(index.built_at)
      expect(builtAt.getTime()).toBeGreaterThanOrEqual(before)
      expect(builtAt.getTime()).toBeLessThanOrEqual(after)
      expect(index.entries).toEqual([
        {
          file_path: file,
          mtime: OLD.toISOString(),
          source: 'local',
          frontmatter: { memory_id: 'a', title: 'Missing module' },
        },
      ])
    })

    it('should use the stored index when nothing changed', () => {
      writeLocal('a')
      searcher.search({})
      markIndex()

      expect(indexWasReused()).toBe(true)
    })

    it('should share the stored index between searchers', () => {
      writeLocal('a')
      new MemorySearcher(root).search({})
      markIndex()

      expect(indexWasReused()).toBe(true)
    })

    it('should rebuild when a local or a synced file is added', () => {
      writeLocal('a')
      searcher.search({})

      writeLocal('b')
      expect(found()).toEqual(['a', 'b'])

      writeSynced('c')
      expect(found()).toEqual(['a', 'b', 'c'])
    })

    it('should rebuild when a file is newer than the index', () => {
      const file = writeLocal('a', ['title: Before'])
      searcher.search({})

      fs.writeFileSync(file, entryText('a', ['title: After']))
      const later = new Date(Date.now() + 60_000)
      fs.utimesSync(file, later, later)

      const [result] = searcher.search({})
      expect(result!.entry.frontmatter.title).toBe('After')
    })

    // The index holds the mtime of every entry.
    it('should rebuild when a changed file has an mtime older than the index', () => {
      const file = writeLocal('a', ['title: Before'])
      searcher.search({})

      fs.writeFileSync(file, entryText('a', ['title: After']))
      const changed = new Date('2021-01-01T00:00:00.000Z')
      fs.utimesSync(file, changed, changed)

      const [result] = searcher.search({})
      expect(result!.entry.frontmatter.title).toBe('After')
      expect(result!.entry.mtime).toBe(changed.toISOString())
    })

    it('should rebuild without the entry when a file is removed', () => {
      const file = writeLocal('a')
      writeLocal('b')
      searcher.search({})

      fs.rmSync(file)
      expect(found()).toEqual(['b'])
      expect(readIndex().entries).toHaveLength(1)
    })

    // Expected: a file that is not an entry does not make the index stale.
    it('DEFECT: a .md file that is no entry causes a rebuild on every search', () => {
      writeLocal('a')
      writeFile(`${MEMORY_DIR}/README.md`, '# Notes\n')
      searcher.search({})
      markIndex()

      expect(indexWasReused()).toBe(false)
    })

    it.each(['{ not json', '', 'null'])(
      'should rebuild when the index file holds %j',
      content => {
        writeLocal('a')
        fs.mkdirSync(path.dirname(indexPath), { recursive: true })
        fs.writeFileSync(indexPath, content)

        expect(found()).toEqual(['a'])
        expect(readIndex().entries).toHaveLength(1)
      }
    )

    // A rebuild, as for an index that is not JSON.
    it('should rebuild when the index file has no entries', () => {
      writeLocal('a')
      fs.mkdirSync(path.dirname(indexPath), { recursive: true })
      fs.writeFileSync(indexPath, '{}')

      expect(found()).toEqual(['a'])
      expect(readIndex().entries).toHaveLength(1)
    })

    it.each([
      ['an item that is null', [null]],
      [
        'an item with no path',
        [{ mtime: 'x', source: 'local', frontmatter: {} }],
      ],
      [
        'an item with no front matter',
        [{ file_path: 'x', mtime: 'x', source: 'local' }],
      ],
      [
        'front matter that is a list',
        [{ file_path: 'x', mtime: 'x', source: 'local', frontmatter: [] }],
      ],
    ])('should rebuild when the stored index has %s', (_name, entries) => {
      writeLocal('a')
      fs.mkdirSync(path.dirname(indexPath), { recursive: true })
      fs.writeFileSync(
        indexPath,
        JSON.stringify({
          version: 2,
          built_at: new Date().toISOString(),
          entries,
        })
      )

      expect(found()).toEqual(['a'])
      expect(searcher.search({ text: 'a' })).toHaveLength(1)
      expect(readIndex().entries).toHaveLength(1)
    })

    // Version 1 held front matter as it was read before YAML was.
    it.each([1, 999])(
      'should rebuild when the stored index has version %i',
      version => {
        writeLocal('a')
        searcher.search({})
        markIndex()
        fs.writeFileSync(indexPath, JSON.stringify({ ...readIndex(), version }))

        expect(indexWasReused()).toBe(false)
        expect(readIndex().version).toBe(2)
      }
    )

    it('should still return results when the index cannot be written', () => {
      writeLocal('a')
      writeFile('blocked', 'a file, not a folder')
      searcher = new MemorySearcher(root, { cacheDir: 'blocked' })

      expect(found()).toEqual(['a'])
    })
  })

  describe('config', () => {
    it('should use a custom memoryDir', () => {
      writeLocal('default')
      writeFile('notes/pattern/custom.md', entryText('custom'))
      searcher = new MemorySearcher(root, { memoryDir: 'notes' })

      expect(found()).toEqual(['custom'])
    })

    it('should use a custom cacheDir for the index and synced entries', () => {
      writeLocal('a')
      writeSynced('default-cache')
      writeFile(
        `store/projects/org-b/project-b/${MEMORY_DIR}/pattern/b.md`,
        entryText('b')
      )
      searcher = new MemorySearcher(root, { cacheDir: 'store' })

      expect(found()).toEqual(['a', 'b'])
      expect(fs.existsSync(path.join(root, 'store/memory-index.json'))).toBe(
        true
      )
      expect(fs.existsSync(indexPath)).toBe(false)
    })

    // Expected: the patterns decide where synced entries are looked for.
    it('DEFECT: syncedMemoryPatterns is ignored', () => {
      writeSynced('a')
      writeFile('synced/org-b/project-b/b.md', entryText('b'))
      searcher = new MemorySearcher(root, {
        syncedMemoryPatterns: ['synced/*/*/*.md'],
      })

      expect(found()).toEqual(['a'])
    })
  })

  describe('invalidateIndex', () => {
    it('should remove the index file, and leave the entries', () => {
      const file = writeLocal('a')
      searcher.search({})
      expect(fs.existsSync(indexPath)).toBe(true)

      searcher.invalidateIndex()

      expect(fs.existsSync(indexPath)).toBe(false)
      expect(fs.existsSync(file)).toBe(true)
    })

    it('should make the next search rebuild', () => {
      const file = writeLocal('a')
      writeLocal('b')
      searcher.search({})
      fs.rmSync(file)

      searcher.invalidateIndex()

      expect(found()).toEqual(['b'])
    })

    it('should do nothing when there is no index', () => {
      expect(() => searcher.invalidateIndex()).not.toThrow()
      expect(fs.readdirSync(root)).toEqual([])
    })
  })
})
