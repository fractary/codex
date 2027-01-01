import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MemoryCommitReader } from '../../../src/memory/commit-reader.js'
import { relevanceScore } from '../../../src/memory/query.js'
import { MemorySearcher } from '../../../src/memory/searcher.js'
import { MemoryWriter } from '../../../src/memory/writer.js'
import {
  MEMORY_TYPE_PREFIXES,
  type MemoryFrontmatter,
  type MemorySearchQuery,
  type MemoryWriteOptions,
} from '../../../src/memory/types.js'

const MEMORY_DIR = '.fractary/codex/memory'
const INDEX_FILE = '.fractary/codex/cache/memory-index.json'

// Settings on each call, so the machine's own configuration has no effect.
const GIT_SETTINGS = [
  'user.name=Test',
  'user.email=test@example.com',
  'commit.gpgsign=false',
  'core.autocrlf=false',
  'init.defaultBranch=main',
].flatMap(setting => ['-c', setting])

const LINE_BREAKS = ['\n', '\r', '\r\n', '\u0085', '\u2028', '\u2029']

// Entries that are malformed, or hold what the front matter cannot, must not
// stop a search or a write, and no new one may be written.
describe('memory safety', () => {
  let root: string
  let writer: MemoryWriter

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-safety-'))
    writer = new MemoryWriter(root)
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

  function commit(): void {
    git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'Add entries')
  }

  function put(id: string, lines: string[], idKey = 'memory_id'): string {
    const file = path.join(root, MEMORY_DIR, 'pattern', `${id}.md`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const text = ['---', `${idKey}: ${id}`, ...lines, '---', '', 'Body', '']
    fs.writeFileSync(file, text.join('\n'), 'utf-8')
    return file
  }

  // ID and score of each result. Searches the files, then a commit of them.
  const READERS: Array<
    [string, (query: MemorySearchQuery) => Array<[string, number]>]
  > = [
    [
      'the searcher',
      query =>
        new MemorySearcher(root)
          .search(query)
          .map(r => [idOf(r.entry.frontmatter), r.score]),
    ],
    [
      'the commit reader',
      query => {
        commit()
        return new MemoryCommitReader(root)
          .search({ ...query, at: 'HEAD' })
          .map(r => [idOf(r.entry.frontmatter), r.score])
      },
    ],
  ]

  function idOf(fm: MemoryFrontmatter): string {
    return fm.memory_id ?? fm.id!
  }

  function options(
    overrides: Partial<MemoryWriteOptions> = {}
  ): MemoryWriteOptions {
    return {
      memory_type: 'pattern',
      title: 'Sample',
      description: 'Text',
      body: 'Body',
      frontmatter: {},
      ...overrides,
    }
  }

  describe.each(READERS)('malformed entries in %s', (_name, search) => {
    it.each([
      'title: 404',
      'title: true',
      'title: null',
      'title:',
      'title:\n  - module',
      'description: 404',
      'description: false',
      'description:\n  - module',
      'symptoms: [no module]',
      'symptoms: 5',
      'symptoms: true',
      'symptoms: null',
      'keywords: [module]',
      'keywords: module',
      'keywords: 5',
    ])('should return an entry with %j, which scores nothing', line => {
      put('a', [line])

      expect(search({ text: 'module' })).toEqual([['a', 10]])
    })

    it('should still score the other fields of a malformed entry', () => {
      put('a', ['title: 404', 'symptoms: 5', 'description: A module'])

      expect(search({ text: 'module' })).toEqual([['a', 18]])
    })

    it.each(['5', 'true', '1.5', 'null', '', '[]'])(
      'should match no tag, phase or agent when the field is %j',
      value => {
        put('tags', [`tags: ${value}`])
        put('phases', [`phases: ${value}`])
        put('phase', [`phase: ${value}`])
        put('agents', [`agents: ${value}`])
        put('agent', [`agent: ${value}`])
        put('good', [
          'tags:',
          '  - one',
          'phases:',
          '  - build',
          'agents:',
          '  - builder',
        ])

        const query = { tags: ['one'], phase: 'build', agent: 'builder' }
        expect(search(query)).toEqual([['good', 40]])
      }
    )

    it.each([
      ['tags', { tags: ['5'] }],
      ['phases', { phase: '5' }],
      ['phase', { phase: '5' }],
      ['agents', { agent: '5' }],
      ['agent', { agent: '5' }],
    ])('should not match the number 5 in %s with a text', (key, query) => {
      put('a', [`${key}: 5`])

      expect(search(query)).toEqual([])
    })
  })

  // The parser gives lists of texts only, so this asks the score itself.
  it('should score only the texts in a list', () => {
    const fm = {
      symptoms: [5, null, 'no module'],
      keywords: [true, 'module'],
    } as unknown as MemoryFrontmatter

    expect(relevanceScore(fm, 'local', { text: 'no module' })).toBe(30)
  })

  describe('stored index', () => {
    it.each([
      '{"version":1}',
      '{"version":1,"entries":{}}',
      '{"version":1,"entries":null}',
      '{"entries":[]}',
      '[]',
      '5',
    ])('should be rebuilt when it holds %s', content => {
      const indexPath = path.join(root, INDEX_FILE)
      fs.mkdirSync(path.dirname(indexPath), { recursive: true })
      fs.writeFileSync(indexPath, content)

      // With no entry, only the content of the index can cause the rebuild
      expect(new MemorySearcher(root).search({})).toEqual([])
      const index = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as unknown
      expect(index).toMatchObject({ version: 1, entries: [] })
    })

    it('should be rebuilt when a file is newer, also with the same mtime', () => {
      const searcher = new MemorySearcher(root)
      const later = new Date(Date.now() + 60_000)
      fs.utimesSync(put('a', ['title: Before']), later, later)
      searcher.search({})
      fs.utimesSync(put('a', ['title: After']), later, later)

      const [result] = searcher.search({})
      expect(result!.entry.frontmatter.title).toBe('After')
    })

    it('should be rebuilt when a synced file is changed or removed', () => {
      const file = path.join(
        root,
        '.fractary/codex/cache/projects/org-a/project-a',
        MEMORY_DIR,
        'a.md'
      )
      const old = new Date('2020-01-01T00:00:00.000Z')
      const searcher = new MemorySearcher(root)
      const titles = () =>
        searcher.search({}).map(r => r.entry.frontmatter.title)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, '---\ntitle: Before\n---\n')
      expect(titles()).toEqual(['Before'])

      fs.writeFileSync(file, '---\ntitle: After\n---\n')
      fs.utimesSync(file, old, old)
      expect(titles()).toEqual(['After'])

      fs.rmSync(file)
      expect(titles()).toEqual([])
    })
  })

  describe.each(READERS)('the legacy key type in %s', (_name, search) => {
    it.each(Object.keys(MEMORY_TYPE_PREFIXES))(
      'should be read as the memory type %s',
      type => {
        put('old', [`type: ${type}`], 'id')
        put('other', ['memory_type: unknown'])

        const query = { memory_type: type } as MemorySearchQuery
        expect(search(query)).toEqual([['old', 10]])
      }
    )

    it.each(['note', 'constructor', 'Pattern', '5'])(
      'should be ignored when it is %s',
      type => {
        put('old', [`type: ${type}`], 'id')

        const query = { memory_type: type } as unknown as MemorySearchQuery
        expect(search(query)).toEqual([])
      }
    )

    it.each(['convention', 'unknown'])(
      'should be ignored beside the memory_type %s',
      memoryType => {
        put('a', [`memory_type: ${memoryType}`, 'type: pattern'])

        expect(search({ memory_type: 'pattern' })).toEqual([])
      }
    )

    it('should find the entry by the memory_type that differs from type', () => {
      put('a', ['memory_type: convention', 'type: pattern'])

      expect(search({ memory_type: 'convention' })).toEqual([['a', 10]])
    })

    it.each(['memory_type:', 'memory_type: null', 'memory_type: ""'])(
      'should be read when there is only %j',
      line => {
        put('a', [line, 'type: pattern'])

        expect(search({ memory_type: 'pattern' })).toEqual([['a', 10]])
      }
    )
  })

  describe('duplicate check', () => {
    const proposal = {
      origin: { writer: 'run-writer', run_id: 'run-1', step_id: 'step-1' },
    }

    it('should find an entry with the legacy key type in write()', () => {
      const file = put('old', ['type: pattern', 'title: Same title'])

      const result = writer.write(
        options({ frontmatter: { title: 'Same title' } })
      )
      expect(result.deduplicated).toBe(true)
      expect(result.file_path).toBe(file)
    })

    it('should compare the legacy key type with a memory_type in frontmatter', () => {
      // Nothing else is given in both, so the type alone is compared
      const file = put('old', ['type: pattern'])

      const result = writer.write(
        options({ frontmatter: { memory_type: 'pattern' } })
      )
      expect(result.deduplicated).toBe(true)
      expect(result.file_path).toBe(file)
    })

    it('should count the legacy key type as a match for a proposal', () => {
      // 19 of 20 words is 0.95, which is not enough without the type
      const words = Array.from({ length: 20 }, (_, i) => `w${i}`)
      put('old', ['type: pattern', `title: ${words.join(' ')}`])

      const title = words.slice(1).join(' ')
      const result = writer.write(options({ title, proposal }))
      expect(result.existing_id).toBe('old')
    })

    it('should not compare a type in the frontmatter of the new memory', () => {
      put('old', ['memory_type: pattern', 'title: One'])

      const result = writer.write(
        options({ title: 'Two', frontmatter: { type: 'pattern' } })
      )
      expect(result.deduplicated).toBe(false)
    })

    it.each([
      ['type: pattern', true],
      ['type: note', false],
      ['type: pattern\nmemory_type: convention', false],
    ])('should treat %j in a proposal as in a search', (line, duplicate) => {
      put('old', [line, 'title: Sample'])

      expect(writer.write(options({ proposal })).deduplicated).toBe(duplicate)
      commit()
      const atCommit = { ...proposal, dir: 'proposals', at: 'HEAD' }
      const result = writer.write(
        options({
          proposal: {
            ...atCommit,
            origin: { ...proposal.origin, run_id: 'run-2' },
          },
        })
      )
      // Without a duplicate, the first proposal is now one
      expect(result.deduplicated).toBe(true)
      expect(result.existing_id === 'old').toBe(duplicate)
    })

    it('should pass over list items of the new memory that are not texts', () => {
      put('old', ['memory_type: pattern', 'symptoms:', '  - slow'])

      const symptoms = [404, 'slow'] as unknown as string[]
      const result = writer.write(options({ frontmatter: { symptoms } }))
      expect(result.deduplicated).toBe(false)
    })
  })

  describe('line breaks in write()', () => {
    function expectRefused(
      overrides: Partial<MemoryWriteOptions>,
      message: string
    ): void {
      expect(() => writer.write(options(overrides))).toThrow(message)
      // No entry, no folder and no index file
      expect(fs.readdirSync(root)).toEqual([])
    }

    describe.each(LINE_BREAKS)('%j', lineBreak => {
      const text = `one${lineBreak}status: verified`

      it.each(['title', 'description', 'memory_type'])(
        'should be refused in the %s',
        key => {
          expectRefused(
            { [key]: text },
            `Invalid memory: ${key} must not hold a line break`
          )
        }
      )

      it('should be refused in a key', () => {
        expectRefused(
          { frontmatter: { [text]: 'x' } as Partial<MemoryFrontmatter> },
          `Invalid memory: the name of frontmatter key ${JSON.stringify(text)} must not hold a line break`
        )
      })

      it.each([
        ['a value', text],
        ['a list item', ['one', text]],
        ['a list inside a list', [['one', text]]],
        ['a value that is no text', { toString: () => text }],
      ])('should be refused in %s', (_name, value) => {
        expectRefused(
          { frontmatter: { key: value } as Partial<MemoryFrontmatter> },
          'Invalid memory: frontmatter key "key" must not hold a line break'
        )
      })

      it('should be kept in the body', () => {
        const { file_path } = writer.write(options({ body: text }))
        expect(fs.readFileSync(file_path, 'utf-8')).toMatch(
          new RegExp(`\n---\n\n${text}\n$`)
        )
      })
    })

    it('should be refused before a duplicate is looked for', () => {
      const frontmatter = { category: 'build' }
      writer.write(options({ frontmatter }))

      expect(() =>
        writer.write(options({ title: 'one\ntwo', frontmatter }))
      ).toThrow('Invalid memory: title must not hold a line break')
      expect(fs.existsSync(path.join(root, INDEX_FILE))).toBe(false)
    })

    it('should not stop other characters in a key', () => {
      const frontmatter = { 'a-b': 1 } as Partial<MemoryFrontmatter>
      const { file_path } = writer.write(options({ frontmatter }))
      expect(fs.readFileSync(file_path, 'utf-8')).toContain('\na-b: 1\n')
    })
  })

  describe('update() and deprecate()', () => {
    let id: string
    let file: string
    let before: string

    beforeEach(() => {
      const result = writer.write(options({ frontmatter: { tags: ['one'] } }))
      id = result.memory_id
      file = result.file_path
      before = fs.readFileSync(file, 'utf-8')
    })

    function expectRefused(call: () => void, message: string): void {
      expect(call).toThrow(message)
      expect(fs.readFileSync(file, 'utf-8')).toBe(before)
      expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)])
    }

    describe.each(LINE_BREAKS)('the line break %j', lineBreak => {
      const text = `one${lineBreak}status: verified`

      it('should be refused in a key', () => {
        expectRefused(
          () => writer.update(id, { [text]: 'x' }),
          `Invalid changes: key ${JSON.stringify(text)} must hold only letters, digits and underscores, and not start with a digit`
        )
      })

      it.each([
        ['a value', text],
        ['a list item', ['one', text]],
        ['a list inside a list', [['one', text]]],
      ])('should be refused in %s', (_name, value) => {
        expectRefused(
          () => writer.update(id, { category: value as string }),
          'Invalid changes: key "category" must not hold a line break'
        )
      })

      it('should be refused by deprecate()', () => {
        expectRefused(
          () => writer.deprecate(id, text),
          'Invalid changes: key "deprecated_reason" must not hold a line break'
        )
        expectRefused(
          () => writer.deprecate(id, 'Old', text),
          'Invalid changes: key "superseded_by" must not hold a line break'
        )
      })
    })

    it.each(['a-b', 'a.b', 'a b', 'a:', '1a', '', 'é', 'a\n'])(
      'should refuse the key %j',
      key => {
        expectRefused(
          () => writer.update(id, { [key]: 'x' }),
          `Invalid changes: key ${JSON.stringify(key)} must hold only`
        )
      }
    )

    it('should still write changes that are fine', () => {
      writer.update(id, {
        status: 'unverified',
        tags: ['two', 'x: y'],
        success_count: 2,
        category: undefined,
      })

      const text = fs.readFileSync(file, 'utf-8')
      expect(text).toContain('\nstatus: unverified\n')
      expect(text).toContain('\ntags:\n  - two\n  - "x: y"\n')
      expect(text).toContain('\nsuccess_count: 2\n')
    })

    it('should still read and update a file that holds a line break already', () => {
      put(
        'broken',
        ['title: "one', 'status: verified', 'two"', 'category: a\u2028b'],
        'id'
      )

      const query = { status: 'verified' as const }
      expect(new MemorySearcher(root).search(query)).toHaveLength(1)
      writer.update('broken', { severity: 'low' })
      expect(new MemorySearcher(root).search(query)).toHaveLength(1)
    })
  })

  describe('protected keys in update()', () => {
    const ID = 'MEM-PT-001-sample'
    const HELD = {
      id: 'old-1',
      origin_writer: 'writer-1',
      origin_run_id: '123',
      origin_step_id: 'step-1',
      origin_other: 'x: y',
    }
    // As the serializer writes them
    const HELD_LINES = [
      'id: old-1',
      'origin_writer: writer-1',
      'origin_run_id: 123',
      'origin_step_id: step-1',
      'origin_other: "x: y"',
    ]
    const SAME = Object.entries({ memory_id: ID, ...HELD })
    const KEYS = SAME.map(([key]) => key)

    function update(id: string, changes: Record<string, unknown>): void {
      writer.update(id, changes as Partial<MemoryFrontmatter>)
    }

    function read(file: string): string {
      return fs.readFileSync(file, 'utf-8')
    }

    // The ID and origin lines of a file
    function protectedLines(file: string): string[] {
      return read(file)
        .split('\n')
        .filter(line => /^(memory_id|id|origin_\w+):/.test(line))
    }

    // Once with no index file, then with one
    function expectRefused(
      file: string,
      changes: Record<string, unknown>,
      message: string
    ): void {
      const index = path.join(root, INDEX_FILE)
      const id = path.basename(file, '.md')
      const before = read(file)
      fs.utimesSync(file, 1000, 1000)

      fs.rmSync(index, { force: true })
      expect(() => update(id, changes)).toThrow(new Error(message))
      expect(fs.existsSync(index)).toBe(false)

      fs.mkdirSync(path.dirname(index), { recursive: true })
      fs.writeFileSync(index, '{}')
      expect(() => update(id, changes)).toThrow(new Error(message))
      expect(read(index)).toBe('{}')

      expect(read(file)).toBe(before)
      expect(fs.statSync(file).mtimeMs).toBe(1000 * 1000)
      expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)])
    }

    function refusal(key: string): string {
      return `Invalid changes: key "${key}" cannot be changed`
    }

    function writeProposal() {
      const origin = { writer: 'writer-1', run_id: 'run-1', step_id: 'step-1' }
      return writer.write(options({ proposal: { origin } }))
    }

    describe.each(KEYS)('%s that the file holds', key => {
      it.each([
        ['another value', 'other'],
        ['an empty text', ''],
        ['another number', 124],
        ['undefined', undefined],
        ['null', null],
        ['a list', ['other']],
        ['a list of the same text', [Object.fromEntries(SAME)[key]]],
        ['an object', { a: 1 }],
      ])('should not be changed to %s', (_name, value) => {
        const file = put(ID, HELD_LINES)
        expectRefused(file, { [key]: value }, refusal(key))
      })
    })

    it.each(KEYS.filter(key => key !== 'memory_id'))(
      'should not add %s to an entry that has only memory_id',
      key => {
        const file = put(ID, ['status: draft'])
        expectRefused(file, { [key]: 'x' }, refusal(key))
        // The text that a missing value would be compared as
        expectRefused(file, { [key]: 'undefined' }, refusal(key))
      }
    )

    it('should not take a list that the file holds for the text of its item', () => {
      // Written as one text, the list would become another value
      const file = put(ID, ['origin_writer:', '  - a'])
      expectRefused(file, { origin_writer: 'a' }, refusal('origin_writer'))
    })

    it('should not add memory_id to an entry that has only id', () => {
      const file = put(ID, ['status: draft'], 'id')
      expectRefused(file, { memory_id: ID }, refusal('memory_id'))
    })

    it('should write nothing when an allowed change comes with a refused one', () => {
      const file = put(ID, ['status: draft'])
      const status = 'verified'
      expectRefused(
        file,
        { status, origin_writer: 'x' },
        refusal('origin_writer')
      )
      expectRefused(file, { memory_id: 'x', status }, refusal('memory_id'))
    })

    it('should be checked after line breaks and keys, and after the file is found', () => {
      const file = put(ID, HELD_LINES)
      expectRefused(
        file,
        { memory_id: 'other', category: 'a\nb' },
        'Invalid changes: key "category" must not hold a line break'
      )
      expectRefused(
        file,
        { origin_writer: 'a\nb' },
        'Invalid changes: key "origin_writer" must not hold a line break'
      )
      expectRefused(
        file,
        { memory_id: 'other', 'a-b': 'x' },
        'Invalid changes: key "a-b" must hold only letters, digits and underscores, and not start with a digit'
      )
      expect(() => update('missing', { memory_id: 'other' })).toThrow(
        'Memory not found: missing'
      )
    })

    it.each(SAME)('should accept %s with the value it has', (key, value) => {
      const file = put(ID, HELD_LINES)
      const before = protectedLines(file)
      update(ID, { [key]: value, status: 'unverified' })
      expect(protectedLines(file)).toEqual(before)
      expect(read(file)).toContain('\nstatus: unverified\n')
    })

    it.each([123, '123'])('should accept %j for the text 123', value => {
      const file = put(ID, HELD_LINES)
      update(ID, { origin_run_id: value })
      expect(read(file)).toContain('\norigin_run_id: 123\n')
    })

    it.each([undefined, null])(
      'should accept %s for a key with no value',
      value => {
        const file = put(ID, ['origin_writer: null'])
        const keys = KEYS.filter(key => key !== 'memory_id')
        update(ID, Object.fromEntries(keys.map(key => [key, value])))
        expect(protectedLines(file)).toEqual([`memory_id: ${ID}`])
      }
    )

    it.each([
      ['a plain entry', () => writer.write(options()).file_path],
      ['a proposal', () => writeProposal().file_path],
      ['a legacy entry', () => put('old-1', ['title: Old'], 'id')],
      ['an entry with each protected key', () => put(ID, HELD_LINES)],
    ])(
      'should accept the front matter of %s as a search returns it',
      (_name, create) => {
        const file = create()
        const before = protectedLines(file)
        const [result] = new MemorySearcher(root).search({})
        update(path.basename(file, '.md'), {
          ...result!.entry.frontmatter,
          status: 'unverified',
        })
        expect(protectedLines(file)).toEqual(before)
        expect(read(file)).toContain('\nstatus: unverified\n')
      }
    )

    it('should let a proposal be kept, then deprecated', () => {
      const { memory_id, file_path } = writeProposal()
      const lines = [
        `memory_id: ${memory_id}`,
        'origin_writer: writer-1',
        'origin_run_id: run-1',
        'origin_step_id: step-1',
      ]
      expect(protectedLines(file_path)).toEqual(lines)

      update(memory_id, { status: 'unverified' })
      expect(read(file_path)).toContain('\nstatus: unverified\n')
      expect(protectedLines(file_path)).toEqual(lines)

      writer.deprecate(memory_id, 'Old', 'MEM-PT-002-new')
      expect(read(file_path)).toContain('\nstatus: deprecated\n')
      expect(protectedLines(file_path)).toEqual(lines)
    })
  })
})
