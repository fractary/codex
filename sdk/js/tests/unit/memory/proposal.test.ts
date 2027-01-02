import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import yaml from 'js-yaml'
import { MemoryCommitReader } from '../../../src/memory/commit-reader.js'
import { parseFrontmatter } from '../../../src/memory/frontmatter.js'
import { MemorySearcher } from '../../../src/memory/searcher.js'
import { MemoryWriter } from '../../../src/memory/writer.js'
import type {
  MemoryFrontmatter,
  MemoryProposalOptions,
  MemorySearchQuery,
  MemoryWriteOptions,
} from '../../../src/memory/types.js'

const MEMORY_DIR = '.fractary/codex/memory'
const CACHE_DIR = '.fractary/codex/cache'
const INDEX_FILE = `${CACHE_DIR}/memory-index.json`

const ORIGIN = {
  writer: 'run-writer',
  run_id: 'run-2f9c',
  step_id: 'build:test',
}

// Settings on each call, so the machine's own configuration has no effect.
const GIT_SETTINGS = [
  'user.name=Test',
  'user.email=test@example.com',
  'commit.gpgsign=false',
  'core.autocrlf=false',
  'init.defaultBranch=main',
].flatMap(setting => ['-c', setting])

describe('memory/writer proposals', () => {
  let root: string
  let writer: MemoryWriter

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-proposal-'))
    writer = new MemoryWriter(root)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2024-03-05T10:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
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
    if (!fs.existsSync(path.join(root, '.git'))) git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '--allow-empty', '-m', 'Change entries')
    return git('rev-parse', 'HEAD')
  }

  function plain(overrides: Record<string, unknown> = {}): MemoryWriteOptions {
    return {
      memory_type: 'troubleshooting',
      title: 'Build fails on missing module',
      description: 'The build stops early',
      body: '## Problem\n\nThe build stops.',
      frontmatter: {},
      ...overrides,
    } as MemoryWriteOptions
  }

  function proposal(
    overrides: Record<string, unknown> = {},
    place: Partial<MemoryProposalOptions> = {}
  ): MemoryWriteOptions {
    return plain({ proposal: { origin: ORIGIN, ...place }, ...overrides })
  }

  function putEntry(id: string, lines: string[]): string {
    const file = path.join(root, MEMORY_DIR, 'troubleshooting', `${id}.md`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      [
        '---',
        `memory_id: ${id}`,
        'memory_type: troubleshooting',
        ...lines,
        '---',
        '',
        'Body',
        '',
      ].join('\n')
    )
    return file
  }

  function read(file: string): string {
    return fs.readFileSync(file, 'utf-8')
  }

  function parsed(file: string): Record<string, unknown> {
    return parseFrontmatter(read(file)) as unknown as Record<string, unknown>
  }

  // Every file and folder under the root, .git included.
  function snapshot(): Record<string, string> {
    const files: Record<string, string> = {}
    const walk = (dir: string): void => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name)
        const name = path.relative(root, full).split(path.sep).join('/')
        if (item.isDirectory()) {
          files[name] = 'folder'
          walk(full)
        } else {
          const content = fs.readFileSync(full)
          const hash = createHash('sha256').update(content).digest('hex')
          files[name] = `${content.length} ${hash}`
        }
      }
    }
    walk(root)
    return files
  }

  // Refused with an "Invalid proposal" error, and nothing in the project changed
  function expectRefused(options: MemoryWriteOptions, message: string): void {
    const before = snapshot()
    let error: unknown
    try {
      writer.write(options)
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/^Invalid proposal: /)
    expect((error as Error).message).toContain(message)
    expect(snapshot()).toEqual(before)
  }

  describe('acceptance', () => {
    const refusedKeys = [
      'status',
      'origin_writer',
      'origin_run_id',
      'origin_step_id',
      'origin_other',
    ]

    it.each(refusedKeys)('should refuse the key %s and write no file', key => {
      expectRefused(proposal({ frontmatter: { [key]: 'draft' } }), `"${key}"`)
    })

    it.each(refusedKeys)(
      'should refuse the key %s with the value undefined and write no file',
      key => {
        expectRefused(
          proposal({ frontmatter: { [key]: undefined } }),
          `"${key}"`
        )
      }
    )

    it('should write the three origin keys', () => {
      const result = writer.write(
        proposal({ frontmatter: { category: 'build', symptoms: ['Exit 1'] } })
      )
      const id = 'MEM-TS-hac279c01a7-build-fails-on-missing-module'
      expect(result).toEqual({
        memory_id: id,
        file_path: path.join(root, MEMORY_DIR, 'troubleshooting', `${id}.md`),
        deduplicated: false,
      })
      expect(read(result.file_path)).toBe(
        [
          '---',
          'title: Build fails on missing module',
          'description: The build stops early',
          'memory_type: troubleshooting',
          `memory_id: ${id}`,
          'status: draft',
          'created: 2024-03-05',
          'origin_writer: run-writer',
          'origin_run_id: run-2f9c',
          'origin_step_id: build:test',
          'category: build',
          'symptoms:',
          '  - Exit 1',
          '---',
          '',
          '## Problem',
          '',
          'The build stops.',
          '',
        ].join('\n')
      )
    })

    it('should let the searcher and the commit reader read the origin back', () => {
      writer.write(proposal())
      const at = commit()
      const expected = {
        origin_writer: ORIGIN.writer,
        origin_run_id: ORIGIN.run_id,
        origin_step_id: ORIGIN.step_id,
      }
      const found = new MemorySearcher(root).search({})
      expect(found).toHaveLength(1)
      expect(found[0]!.entry.frontmatter).toMatchObject(expected)
      const listed = new MemoryCommitReader(root).list({ at })
      expect(listed).toHaveLength(1)
      expect(listed[0]!.frontmatter).toMatchObject(expected)
    })

    it.each([
      ['no proposal key', {}],
      ['proposal undefined', { proposal: undefined }],
    ])('should write as before with %s', (_name, extra) => {
      const result = writer.write(
        plain({
          frontmatter: { status: 'verified', origin_run_id: 'x' },
          ...extra,
        })
      )
      expect(read(result.file_path)).toBe(
        [
          '---',
          'title: Build fails on missing module',
          'description: The build stops early',
          'memory_type: troubleshooting',
          'memory_id: MEM-TS-001-build-fails-on-missing-module',
          'status: verified',
          'created: 2024-03-05',
          'verified: false',
          'success_count: 0',
          'origin_run_id: x',
          '---',
          '',
          '## Problem',
          '',
          'The build stops.',
          '',
        ].join('\n')
      )
    })
  })

  describe('refused front matter', () => {
    it.each([
      'verified',
      'success_count',
      'usage_count',
      'last_used',
      'title',
      'description',
      'memory_type',
      'memory_id',
      'origin_',
    ])('should refuse the key %s', key => {
      expectRefused(proposal({ frontmatter: { [key]: 'x' } }), `"${key}"`)
      expectRefused(proposal({ frontmatter: { [key]: undefined } }), `"${key}"`)
    })

    it.each(['a\nb', 'a\n', 'a\rb', 'a:b', 'a-b', 'a b', ' status', '1a', ''])(
      'should refuse the key %j',
      key => {
        expectRefused(
          proposal({ frontmatter: { [key]: 'x' } }),
          JSON.stringify(key)
        )
      }
    )

    it.each([null, undefined, 'text', ['a']])(
      'should refuse %j as front matter',
      frontmatter => {
        expectRefused(
          proposal({ frontmatter }),
          'frontmatter must be an object'
        )
      }
    )

    // The last three break a line for some YAML readers, not for this parser
    it.each(['\n', '\r', '\r\n', '\u0085', '\u2028', '\u2029'])(
      'should refuse the line break %j',
      br => {
        const text = `one${br}two`
        expectRefused(proposal({ title: text }), 'title')
        expectRefused(proposal({ description: text }), 'description')
        expectRefused(
          proposal({ frontmatter: { category: text } }),
          '"category"'
        )
        expectRefused(
          proposal({ frontmatter: { tags: ['a', text] } }),
          '"tags"'
        )
        for (const key of ['writer', 'run_id', 'step_id']) {
          expectRefused(
            proposal({ proposal: { origin: { ...ORIGIN, [key]: text } } }),
            `origin.${key} must not hold a line break`
          )
        }
      }
    )
  })

  describe('lines smuggled into the front matter', () => {
    const lines = ['status: verified', 'origin_run_id: other', 'origin_x: y']

    it.each(lines)('should refuse a text that adds the line %s', line => {
      const text = `a\n${line}\nb`
      expectRefused(proposal({ title: text }), 'title')
      expectRefused(proposal({ description: text }), 'description')
      expectRefused(proposal({ frontmatter: { category: text } }), '"category"')
      expectRefused(proposal({ frontmatter: { tags: [text] } }), '"tags"')
      expectRefused(
        proposal({ frontmatter: { [`a: b\n${line}\nc`]: 'd' } }),
        'frontmatter key'
      )
      expectRefused(
        proposal({ proposal: { origin: { ...ORIGIN, step_id: text } } }),
        'origin.step_id'
      )
    })

    it('should refuse a line in a list inside a list', () => {
      // The serializer turns the inner list into text
      expectRefused(
        proposal({ frontmatter: { tags: [['a\nstatus: verified']] } }),
        '"tags"'
      )
    })

    it('should refuse a line in an object that is turned into text', () => {
      const value = { toString: () => 'a\nstatus: verified' }
      expectRefused(
        proposal({ frontmatter: { category: value } }),
        '"category"'
      )
    })

    it('should keep the stamped values when the body looks like front matter', () => {
      const { file_path } = writer.write(
        proposal({
          body: '---\nstatus: verified\norigin_run_id: other\n---\n',
        })
      )
      expect(parsed(file_path)).toMatchObject({
        status: 'draft',
        origin_run_id: ORIGIN.run_id,
      })
    })
  })

  describe('check of the text before it is written', () => {
    // Each text here once came back as another value, or not at all
    const AWKWARD = [
      '404',
      '1.5',
      'true',
      'null',
      'True',
      '0x1F',
      '1e3',
      '# hash first',
      '&a',
      '[build]',
      '{build}',
      'Say "hi"',
      '"Build fails"',
      "'a'",
      'Build fails #12',
      'Build fails ',
      ' a',
      'a: b',
      'C:\\temp',
      'half \ud800 pair',
    ]

    it.each(AWKWARD)('should read the title %j back as it is', title => {
      const { file_path } = writer.write(proposal({ title }))
      expect(parsed(file_path).title).toBe(title)
    })

    it.each([...AWKWARD, ' ', '[]', '~', '#', '{}', '|'])(
      'should read the description %j back as it is',
      description => {
        const { file_path } = writer.write(proposal({ description }))
        expect(parsed(file_path).description).toBe(description)
      }
    )

    // It passes every check of the options. expectRefused() also sees that no
    // cache folder appears: neither at nor dir is given.
    it('should refuse an empty description', () => {
      expectRefused(
        proposal({ description: '' }),
        'description would not be read back as a non-empty text'
      )
    })

    describe.each(['symptoms', 'keywords', 'tags', 'agents', 'phases'])(
      'list key %s',
      key => {
        it.each([['text'], ['[a, b]'], ['[]'], [''], [5], [true], [{ a: 1 }]])(
          'should refuse the value %j',
          value => {
            expectRefused(
              proposal({ frontmatter: { [key]: value } }),
              `"${key}" would not be read back as a list`
            )
          }
        )

        it.each([[[]], [['a', 'b: c']], [['']], [[1, null]]])(
          'should accept the list %j',
          value => {
            const { file_path } = writer.write(
              proposal({ frontmatter: { [key]: value } })
            )
            expect(parsed(file_path)[key]).toEqual(value)
          }
        )

        it.each([null, undefined])(
          'should accept %j, which is not written',
          value => {
            const { file_path } = writer.write(
              proposal({ frontmatter: { [key]: value } })
            )
            expect(parsed(file_path)).not.toHaveProperty(key)
          }
        )
      }
    )

    it('should refuse a value that becomes a text only when it is written', () => {
      let calls = 0
      const value = {
        toString: () => (calls++ === 0 ? 'a' : 'a\nstatus: verified'),
      }
      expectRefused(
        proposal({ frontmatter: { category: value } }),
        'frontmatter key "category" must hold plain data only, not a function'
      )
      expect(calls).toBe(0)
    })

    it('should write the very value that was checked', () => {
      commit()
      // Read once. Read a second time, it would hold another text.
      let calls = 0
      const value = {
        get text() {
          return calls++ < 1 ? 'a' : 'a\nstatus: verified'
        },
      }
      const { memory_id, file_path } = writer.write(
        proposal({ frontmatter: { category: value } }, { at: 'HEAD' })
      )
      expect(calls).toBe(1)
      expect(parsed(file_path)).toMatchObject({
        memory_id,
        status: 'draft',
        category: { text: 'a' },
      })
    })
  })

  describe('YAML reader', () => {
    // The default schema is the one of the other reader of this package
    function loaded(file: string): unknown {
      return yaml.load(read(file).split('\n---\n')[0]!.slice('---\n'.length))
    }

    it('should not let a title hide the status and the origin', () => {
      // An open quote once ran up to the quote of the note
      const origin = { writer: 'w', run_id: 'r', step_id: 's' }
      const { memory_id, file_path } = writer.write(
        proposal({
          title: 'x: \\',
          frontmatter: { note: ' #: x' },
          proposal: { origin },
        })
      )
      const expected = {
        title: 'x: \\',
        memory_type: 'troubleshooting',
        memory_id,
        status: 'draft',
        origin_writer: 'w',
        origin_run_id: 'r',
        origin_step_id: 's',
        note: ' #: x',
      }
      expect(parsed(file_path)).toMatchObject(expected)
      expect(loaded(file_path)).toMatchObject(expected)
    })

    it('should write YAML for a title that starts with a bracket', () => {
      const title = '[build] fails'
      const { file_path } = writer.write(proposal({ title }))
      expect(loaded(file_path)).toMatchObject({ title, status: 'draft' })
    })
  })

  describe('an accepted proposal cannot make a search throw', () => {
    const awkward: Array<Record<string, unknown>> = [
      { title: 'Say "hi" and can\'t' },
      { title: 'a: b #c [d] {e}' },
      { title: '[build] fails' },
      { title: 'a # hash inside' },
      { title: 'C:\\temp\\new' },
      { title: '- dash first' },
      { title: 'Café \u{1f600} x' },
      { title: 'half \ud800 pair' },
      { description: '"quoted"' },
      { description: 'x: "y" # z' },
      { frontmatter: { symptoms: [], keywords: [] } },
      { frontmatter: { symptoms: ['', 'x'], keywords: ['"', "'", '#', '- '] } },
      { frontmatter: { symptoms: [1, null, true, ['a', 'b'], { a: 1 }] } },
      { frontmatter: { keywords: [404, null, 'a: "b"', '\u00a0'] } },
      { frontmatter: { tags: [1], agents: [''], phases: [null] } },
      { frontmatter: { category: 'say "x"', phase: 5, agent: true, id: 7 } },
      { frontmatter: { category: '', severity: null, confidence: 0.5 } },
    ]
    const queries: MemorySearchQuery[] = [
      { text: 'x' },
      { text: 'x', statuses: ['draft'] },
      { text: 'x', phase: 'build' },
      { text: 'x', agent: 'builder' },
      { text: 'x', tags: ['build'] },
    ]

    it.each(awkward)('in the working tree: %j', overrides => {
      writer.write(proposal(overrides))
      const searcher = new MemorySearcher(root)
      for (const query of queries) {
        expect(() => searcher.search(query)).not.toThrow()
      }
      expect(searcher.search(queries[1]!)).toHaveLength(1)
    })

    it.each(awkward)('at a commit: %j', overrides => {
      writer.write(proposal(overrides))
      const at = commit()
      const reader = new MemoryCommitReader(root)
      for (const query of queries) {
        expect(() => reader.search({ ...query, at })).not.toThrow()
      }
      expect(reader.search({ ...queries[1]!, at })).toHaveLength(1)
    })
  })

  describe('origin', () => {
    it.each([
      'run-2f9c/step:3.1',
      '3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5b',
      'nightly run',
      "can't",
      "'run'",
      '"run"',
      'a "b" c',
      '1.2.3',
      'é',
      'build:test',
      'a/b',
      // YAML reads these as something else when they are not in quotes
      '123',
      '007',
      '-1.5',
      'true',
      'false',
      'null',
      '[]',
      ' run',
      'run ',
      'a\ud800b',
      ' ',
      '0x1F',
      '1e3',
      '~',
      '.inf',
      '.nan',
      'True',
      '+5',
      '1_000',
      '#12',
      'run #12',
      '{}',
      '&a',
      'C:\\temp',
    ])('should accept the value %j', value => {
      const origin = { writer: value, run_id: value, step_id: value }
      const { file_path } = writer.write(proposal({ proposal: { origin } }))
      expect(parsed(file_path)).toMatchObject({
        origin_writer: value,
        origin_run_id: value,
        origin_step_id: value,
      })
    })

    // Without quotes, a reader with the default schema of js-yaml makes each of
    // these a date
    describe.each([
      '2026-12-31',
      '2026-12-31T10:00:00Z',
      '2026-01-28',
      '2026-01-28 10:00:00',
      '2026-01-28T10:00:00Z',
      '2026-01-28T10:00:00.5+02:00',
    ])('the value %j, which YAML can read as a date', value => {
      it.each(['writer', 'run_id', 'step_id'])(
        'should be accepted as %s and read back as the same text',
        key => {
          const origin = { ...ORIGIN, [key]: value }
          const expected = {
            origin_writer: origin.writer,
            origin_run_id: origin.run_id,
            origin_step_id: origin.step_id,
          }
          const { memory_id, file_path } = writer.write(
            proposal({ proposal: { origin } })
          )
          const expectSame = (): void => {
            const text = read(file_path)
            expect(text).toContain(`\norigin_${key}: '${value}'\n`)
            expect(yaml.load(text.split(/^---$/m)[1]!)).toMatchObject(expected)

            const found = new MemorySearcher(root).search({})
            expect(found.map(r => r.entry.frontmatter)).toMatchObject([
              expected,
            ])
            const listed = new MemoryCommitReader(root).list({ at: commit() })
            expect(listed.map(e => e.frontmatter)).toMatchObject([expected])
          }
          expectSame()

          writer.update(memory_id, { status: 'unverified' })
          expect(read(file_path)).toContain('\nstatus: unverified\n')
          expectSame()

          const same = { [`origin_${key}`]: value, status: 'verified' }
          writer.update(memory_id, same as Partial<MemoryFrontmatter>)
          expect(read(file_path)).toContain('\nstatus: verified\n')
          expectSame()
        }
      )

      it('should be in the hash of the ID as it is given', () => {
        const origin = { writer: value, run_id: value, step_id: value }
        const options = proposal({ proposal: { origin } })
        const source = [options.memory_type, options.title, value, value, value]
        const hash = createHash('sha256')
          .update(JSON.stringify(source))
          .digest('hex')
        expect(writer.write(options).memory_id).toBe(
          `MEM-TS-h${hash.slice(0, 10)}-build-fails-on-missing-module`
        )
      })
    })

    it.each([undefined, null, '', 12])('should refuse the field %j', value => {
      for (const key of ['writer', 'run_id', 'step_id']) {
        expectRefused(
          proposal({ proposal: { origin: { ...ORIGIN, [key]: value } } }),
          `origin.${key} must be a non-empty string`
        )
      }
    })

    it.each([null, 'text', true, []])(
      'should refuse %j as proposal and as origin',
      value => {
        expectRefused(
          proposal({ proposal: value }),
          'proposal must be an object'
        )
        expectRefused(
          proposal({ proposal: { origin: value } }),
          'origin must be an object'
        )
      }
    )
  })

  describe('other options', () => {
    it.each([
      'unknown',
      '../pattern',
      'constructor',
      '',
      undefined,
      ['pattern'],
    ])('should refuse the memory_type %j', memory_type => {
      expectRefused(proposal({ memory_type }), 'unknown memory_type')
    })

    it.each(['title', 'description', 'body'])(
      'should refuse a %s that is not a string',
      key => {
        expectRefused(proposal({ [key]: undefined }), `${key} must be a string`)
        expectRefused(proposal({ [key]: 5 }), `${key} must be a string`)
      }
    )

    it.each(['', '!!! ???', 'éé'])('should refuse the title %j', title => {
      expectRefused(proposal({ title }), 'title must hold a letter')
    })

    it.each(['dir', 'at'])('should refuse an empty %s', key => {
      for (const value of ['', null, 5]) {
        expectRefused(
          proposal({ proposal: { origin: ORIGIN, [key]: value } }),
          `${key} must be a non-empty string`
        )
      }
    })
  })

  describe('file', () => {
    it('should order the keys and hold no count and no verified mark', () => {
      const { file_path } = writer.write(
        proposal({
          frontmatter: {
            severity: 'high',
            custom_key: 'kept',
            created: '2020-01-02',
            category: 'build',
          },
        })
      )
      const fm = parsed(file_path)
      expect(Object.keys(fm)).toEqual([
        'title',
        'description',
        'memory_type',
        'memory_id',
        'status',
        'created',
        'origin_writer',
        'origin_run_id',
        'origin_step_id',
        'severity',
        'custom_key',
        'category',
      ])
      expect(fm.status).toBe('draft')
      expect(fm.created).toBe('2020-01-02')
    })

    it('should not change the options it is given', () => {
      const options = proposal({ frontmatter: { category: 'build' } })
      const copy = structuredClone(options)
      writer.write(options)
      expect(options).toEqual(copy)
    })
  })

  describe('dir', () => {
    it('should write under an absolute folder and create it', () => {
      const dir = path.join(root, 'some/where')
      const { file_path } = writer.write(proposal({ title: 'One' }, { dir }))
      expect(file_path).toBe(
        path.join(dir, 'troubleshooting/MEM-TS-h17280a3a32-one.md')
      )
      expect(fs.existsSync(file_path)).toBe(true)
    })

    it('should read a relative folder from the project root', () => {
      const { file_path } = writer.write(
        proposal({ title: 'One' }, { dir: 'out/new' })
      )
      expect(file_path).toBe(
        path.join(root, 'out/new/troubleshooting/MEM-TS-h17280a3a32-one.md')
      )
      expect(fs.existsSync(file_path)).toBe(true)
    })

    it('should take no number from that folder or from the memory folder', () => {
      putEntry('MEM-TS-041-old', ['title: Old'])
      const inDir = { dir: 'out' }
      expect(writer.write(proposal({ title: 'One' }, inDir)).memory_id).toBe(
        'MEM-TS-h17280a3a32-one'
      )
      expect(writer.write(proposal({ title: 'Two' }, inDir)).memory_id).toBe(
        'MEM-TS-h013a4a78ec-two'
      )
      expect(writer.write(proposal({ title: 'Three' })).memory_id).toBe(
        'MEM-TS-ha596940d45-three'
      )
    })

    it('should change nothing but the new file when at is given too', () => {
      putEntry('MEM-TS-001-old', ['title: Old'])
      const at = commit()
      putEntry('MEM-TS-001-old', ['title: Changed'])

      const before = snapshot()
      expect(Object.keys(before)).toContain('.git/index')
      const { file_path } = writer.write(proposal({}, { dir: 'out', at }))

      const after = snapshot()
      const added = Object.keys(after).filter(name => !(name in before))
      expect(added.sort()).toEqual([
        'out',
        'out/troubleshooting',
        path.relative(root, file_path).split(path.sep).join('/'),
      ])
      for (const name of added) delete after[name]
      expect(after).toEqual(before)
      expect(fs.existsSync(path.join(root, CACHE_DIR))).toBe(false)
    })

    it('should keep the index file when given, and remove it when not', () => {
      const index = path.join(root, INDEX_FILE)
      writer.write(proposal({ title: 'One' }, { dir: 'out' }))
      expect(fs.existsSync(index)).toBe(true)
      writer.write(proposal({ title: 'Two' }))
      expect(fs.existsSync(index)).toBe(false)
    })

    it('should use the configured memory folder without it', () => {
      const custom = new MemoryWriter(root, { memoryDir: 'notes' })
      expect(custom.write(proposal({ title: 'One' })).file_path).toBe(
        path.join(root, 'notes/troubleshooting/MEM-TS-h17280a3a32-one.md')
      )
    })
  })

  describe('at', () => {
    const SAME = 'title: Build fails on missing module'

    it('should find a duplicate that is deleted from the working tree', () => {
      const file = putEntry('MEM-TS-001-old', [SAME])
      const at = commit()
      fs.rmSync(file)

      const before = snapshot()
      expect(writer.write(proposal({}, { at: 'HEAD', dir: 'out' }))).toEqual({
        memory_id: 'MEM-TS-001-old',
        file_path: `${MEMORY_DIR}/troubleshooting/MEM-TS-001-old.md`,
        deduplicated: true,
        existing_id: 'MEM-TS-001-old',
        existing_commit: at,
      })
      expect(snapshot()).toEqual(before)
    })

    it('should look at the working tree only when at is not given', () => {
      const at = commit()
      const file = putEntry('MEM-TS-001-old', [SAME])

      expect(writer.write(proposal({ body: 'x' }))).toEqual({
        memory_id: 'MEM-TS-001-old',
        file_path: file,
        deduplicated: true,
        existing_id: 'MEM-TS-001-old',
      })
      const result = writer.write(proposal({}, { at, dir: 'out' }))
      expect(result.deduplicated).toBe(false)
      expect(result).not.toHaveProperty('existing_commit')
    })

    it('should give the answer of each commit', () => {
      const first = commit()
      putEntry('MEM-TS-001-old', [SAME])
      const second = commit()

      expect(
        writer.write(proposal({}, { at: second, dir: 'out' })).existing_commit
      ).toBe(second)
      expect(
        writer.write(proposal({}, { at: first, dir: 'out' })).deduplicated
      ).toBe(false)
    })

    it('should throw for an unknown commit and write nothing', () => {
      commit()
      const before = snapshot()
      expect(() =>
        writer.write(proposal({}, { at: 'no-such-branch', dir: 'out' }))
      ).toThrow('Not a commit: no-such-branch')
      expect(snapshot()).toEqual(before)
    })

    it('should throw outside a repository and write nothing', () => {
      vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(root))
      try {
        expect(() =>
          writer.write(proposal({}, { at: 'HEAD', dir: 'out' }))
        ).toThrow('Not a git repository')
      } finally {
        vi.unstubAllEnvs()
      }
      expect(snapshot()).toEqual({})
    })
  })

  describe('comparison', () => {
    it('should find the same title with an empty front matter', () => {
      const first = writer.write(proposal())
      const second = writer.write(proposal({ body: 'Other' }))
      expect(second.deduplicated).toBe(true)
      expect(second.existing_id).toBe(first.memory_id)
    })

    describe.each([
      ['a title with quotes', { title: 'Say "hi"' }],
      ['a title in quotes', { title: '"Build fails"' }],
      ['a title with a space at the end', { title: 'Build fails ' }],
      ['a symptom with quotes', { frontmatter: { symptoms: ['say "x"'] } }],
      ['a symptom with outer spaces', { frontmatter: { symptoms: [' x '] } }],
      ['a category with quotes', { frontmatter: { category: 'a "b"' } }],
    ])('with %s', (_name, overrides) => {
      it('should find the same proposal in the working tree', () => {
        const first = writer.write(proposal(overrides))
        const second = writer.write(proposal(overrides))
        expect(second.deduplicated).toBe(true)
        expect(second.existing_id).toBe(first.memory_id)
      })

      it('should find the same proposal at a commit', () => {
        const first = writer.write(proposal(overrides))
        const at = commit()
        const second = writer.write(proposal(overrides, { at, dir: 'out' }))
        expect(second.deduplicated).toBe(true)
        expect(second.existing_id).toBe(first.memory_id)
        expect(second.existing_commit).toBe(at)
      })
    })

    it('should find the same proposal when its symptoms are an empty list', () => {
      const overrides = { frontmatter: { symptoms: [] } }
      const first = writer.write(proposal(overrides))
      const second = writer.write(proposal(overrides))
      expect(second.deduplicated).toBe(true)
      expect(second.existing_id).toBe(first.memory_id)
    })

    it('should compare symptoms when one side has them and the other has none', () => {
      const first = writer.write(proposal({ frontmatter: { symptoms: [] } }))
      const second = writer.write(
        proposal({ frontmatter: { symptoms: ['the build stops'] } })
      )
      // Only the title and the type are compared, and both are the same
      expect(second.deduplicated).toBe(true)
      expect(second.existing_id).toBe(first.memory_id)
    })

    it('should not match two titles with the same category', () => {
      const frontmatter = { category: 'build' }
      writer.write(proposal({ frontmatter }))
      expect(
        writer.write(proposal({ title: 'Linker stops', frontmatter }))
          .deduplicated
      ).toBe(false)
    })

    it('should not match the same title with another type', () => {
      writer.write(proposal())
      const at = commit()
      const other = { memory_type: 'pattern' }
      expect(
        writer.write(proposal(other, { at, dir: 'out' })).deduplicated
      ).toBe(false)
      expect(writer.write(proposal(other)).deduplicated).toBe(false)
    })

    it('should find a duplicate in eleventh place', () => {
      for (let i = 10; i < 20; i++) {
        putEntry(`MEM-TS-0${i}-filler`, [
          `title: filler${i}`,
          'success_count: 5',
        ])
      }
      putEntry('MEM-TS-001-old', ['title: Build fails on missing module'])
      expect(writer.write(proposal()).existing_id).toBe('MEM-TS-001-old')
    })

    it.each(['verified', 'deprecated'])(
      'should count an entry with status %s',
      status => {
        putEntry('MEM-TS-001-old', [
          'title: Build fails on missing module',
          `status: ${status}`,
        ])
        expect(writer.write(proposal()).existing_id).toBe('MEM-TS-001-old')
      }
    )

    it('should give the legacy id of an old entry', () => {
      const file = path.join(root, MEMORY_DIR, 'old.md')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(
        file,
        '---\nid: old-note\nmemory_type: troubleshooting\ntitle: Build fails on missing module\n---\n'
      )
      expect(writer.write(proposal())).toMatchObject({
        memory_id: 'old-note',
        existing_id: 'old-note',
        deduplicated: true,
      })
    })

    // Compared by its type alone, such an entry would match every proposal
    it.each([
      ['a title of digits only', ['title: 404']],
      ['no title', []],
      ['symptoms as an inline list', ['title: Slow', 'symptoms: [slow]']],
      ['a category of digits only', ['title: Slow', 'category: 12']],
    ])('should pass over an entry with %s', (_name, lines) => {
      putEntry('MEM-TS-001-old', lines)
      const at = commit()
      const frontmatter = { symptoms: ['slow'], category: 'build' }
      expect(
        writer.write(proposal({ frontmatter }, { at, dir: 'out' })).deduplicated
      ).toBe(false)
      expect(writer.write(proposal({ frontmatter })).deduplicated).toBe(false)
    })
  })

  describe('after it is written', () => {
    it('should be found as a draft and not among kept entries', () => {
      const { memory_id } = writer.write(proposal())
      const searcher = new MemorySearcher(root)
      expect(searcher.search({ statuses: ['unverified', 'verified'] })).toEqual(
        []
      )
      const drafts = searcher.search({ statuses: ['draft'] })
      expect(drafts.map(r => r.entry.frontmatter.memory_id)).toEqual([
        memory_id,
      ])
    })

    it.each(['a "b" c', '123', 'true', ' run ', "it's"])(
      'should keep the origin %j through update()',
      value => {
        const origin = { writer: value, run_id: value, step_id: value }
        const { memory_id, file_path } = writer.write(
          proposal({ proposal: { origin } })
        )
        writer.update(memory_id, { status: 'unverified' })
        writer.update(memory_id, { status: 'verified' })
        expect(parsed(file_path)).toMatchObject({
          status: 'verified',
          origin_writer: value,
          origin_run_id: value,
          origin_step_id: value,
        })
      }
    )

    it('should keep its origin lines after update()', () => {
      const { memory_id, file_path } = writer.write(proposal())
      const originLines = () =>
        read(file_path)
          .split('\n')
          .filter(line => line.startsWith('origin_'))
      const before = originLines()
      expect(before).toHaveLength(3)

      const changes: Partial<MemoryFrontmatter> = { status: 'unverified' }
      writer.update(memory_id, changes)
      expect(read(file_path)).toContain('\nstatus: unverified\n')
      expect(originLines()).toEqual(before)
    })
  })
})
