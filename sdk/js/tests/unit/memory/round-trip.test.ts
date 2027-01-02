import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import yaml from 'js-yaml'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { MemoryCommitReader } from '../../../src/memory/commit-reader.js'
import { MemorySearcher } from '../../../src/memory/searcher.js'
import { MemoryWriter } from '../../../src/memory/writer.js'
import type { MemoryFrontmatter } from '../../../src/memory/types.js'

// Each of these means something else in YAML when it is written as it is
const AWKWARD = [
  'say "hi"',
  '"quoted"',
  "can't",
  "'quoted'",
  'C:\\new\\temp',
  'ends with \\',
  'Fix #12',
  '#12',
  '[a, b]',
  '{a: b}',
  '[build] fails',
  '&a b',
  '*.ts',
  '!important',
  '- a',
  '-',
  '---',
  '? a',
  ': a',
  '@a/b',
  '`a`',
  '%a',
  '|',
  '>',
  'a: b',
  'a:',
  'a:b',
  'a ',
  '  a  ',
  ' ',
  'true',
  'False',
  'null',
  '~',
  '123',
  '007',
  '-1.50',
  '0x1F',
  '1e3',
  '1_000',
  '.inf',
  'yes',
  'no',
  'off',
  '2026-01-28',
  '2026-01-28T10:00:00Z',
  '12:30',
  '<<',
  '=',
  '',
  'Café \u{1f600} 漢字',
  '\u00a0a\u00a0',
  '\ufeffa',
  'a\tb',
  '\ta',
  'half \ud800 pair',
  '\0',
]

describe('memory round trip', () => {
  let root: string
  let writer: MemoryWriter

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-trip-'))
    writer = new MemoryWriter(root)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2024-03-05T10:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    fs.rmSync(root, { recursive: true, force: true })
  })

  function write(
    title: string,
    description: string,
    frontmatter: Record<string, unknown>
  ) {
    return writer.write({
      memory_type: 'pattern',
      title,
      description,
      body: 'Body',
      frontmatter: frontmatter as Partial<MemoryFrontmatter>,
    })
  }

  function put(content: string): string {
    const file = path.join(root, '.fractary/codex/memory/pattern/held.md')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, 'utf-8')
    return file
  }

  function read(file: string): string {
    return fs.readFileSync(file, 'utf-8')
  }

  function search(): Record<string, unknown> {
    const results = new MemorySearcher(root).search({})
    expect(results).toHaveLength(1)
    return results[0]!.entry.frontmatter as unknown as Record<string, unknown>
  }

  // The only entry, as the searcher and the commit reader give it
  function readBoth(): Array<Record<string, unknown>> {
    const git = (...args: string[]): void => {
      const settings = ['user.name=Test', 'user.email=t@localhost']
      execFileSync(
        'git',
        [
          ...[...settings, 'commit.gpgsign=false'].flatMap(s => ['-c', s]),
          ...args,
        ],
        { cwd: root, stdio: 'pipe' }
      )
    }
    if (!fs.existsSync(path.join(root, '.git'))) git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'Change')
    const entries = new MemoryCommitReader(root).list({ at: 'HEAD' })
    expect(entries).toHaveLength(1)
    const frontmatter: unknown = entries[0]!.frontmatter
    return [search(), frontmatter as Record<string, unknown>]
  }

  describe.each(AWKWARD)('the text %j', text => {
    // No key can be the merge key
    const key = text === '<<' ? 'a' : text
    const frontmatter = {
      category: text,
      tags: [text, 'a', text],
      extra: { [key]: text, list: [[text], { inner: text }] },
      [`key ${text}`]: 1,
    }
    const expected = { title: text, description: text, ...frontmatter }

    it('should be read back after write()', () => {
      write(text, text, frontmatter)
      for (const fm of readBoth()) expect(fm).toMatchObject(expected)
    })

    it('should be read back after update(), which changes the text once', () => {
      const { memory_id, file_path } = write('Sample', 'Text', {})
      const changes = expected as Partial<MemoryFrontmatter>
      writer.update(memory_id, changes)
      for (const fm of readBoth()) expect(fm).toMatchObject(expected)

      const once = read(file_path)
      writer.update(memory_id, {})
      writer.update(memory_id, changes)
      expect(read(file_path)).toBe(once)
    })
  })

  it('should write and read nested maps and lists of maps', () => {
    const frontmatter = {
      review: { by: 'a', steps: [{ name: 'b', done: true }, { name: 'c: d' }] },
      matrix: [[1, 2], [], [[]], {}],
      numbers: [0, -1.5, 1e21, 1e-7, 0.1],
      holes: [null, { none: null }],
      '': { '': [] },
    }
    const { memory_id, file_path } = write('Sample', 'Text', frontmatter)
    for (const fm of readBoth()) expect(fm).toMatchObject(frontmatter)

    const written = read(file_path)
    writer.update(memory_id, {})
    expect(read(file_path)).toBe(
      written.replace('\n---\n\nBody', '\nupdated: 2024-03-05\n---\n\nBody')
    )
  })

  describe('update() of a file written by hand', () => {
    const LONG = `one ${'word '.repeat(60)}two`

    it.each<[string, string, unknown]>([
      ['|', '|\n  one\n  status: verified\n', 'one\nstatus: verified\n'],
      ['|-', '|-\n  one\n\n  two', 'one\n\ntwo'],
      ['|+', '|+\n  one\n\n\n', 'one\n\n\n\n'],
      ['|2', '|2\n    one\n   two\n', '  one\n two\n'],
      ['>', '>\n  one\n  two\n\n  three\n', 'one two\nthree\n'],
      ['a line ---', '|\n  ---\n  status: verified\n  ---\n', null],
      ['a text in double quotes', '"one\n\n  status: verified"', null],
      ['a text in single quotes', "'one\n\n  origin_x: y'", null],
      [
        'escaped line breaks',
        '"a\\r\\nb\\rc\\u2028d\\u0085e"',
        'a\r\nb\rc\u2028d\u0085e',
      ],
      ['a tab after a line break', '"a\\n\\tb"', 'a\n\tb'],
      ['spaces at the ends of lines', '|\n  a  \n  b \n', 'a  \nb \n'],
      ['a long line', LONG, LONG],
    ])('should keep the text of %s', (_name, yamlText, expected) => {
      for (const eol of ['\n', '\r\n']) {
        const text = `---\nid: a\nnote: ${yamlText}\nlast: 1\n---\nBody\n`
        const file = put(text.replace(/\n/g, eol))
        const before = search()
        if (expected !== null) expect(before.note).toBe(expected)
        expect(Object.keys(before)).toEqual(['id', 'note', 'last'])

        writer.update('held', {})
        const once = read(file)
        expect(search()).toEqual({ ...before, updated: '2024-03-05' })
        writer.update('held', {})
        expect(read(file)).toBe(once)
        // One kind of line ending
        expect(once.split(eol).join('')).not.toMatch(/[\r\n]/)
      }
    })

    it('should keep a text in a list and as the last key', () => {
      put('---\nid: a\nlist:\n  - |\n    x: 1\n\n  - b\nlast: |+\n  c\n\n---\n')
      const before = search()
      expect(before).toEqual({ id: 'a', list: ['x: 1\n', 'b'], last: 'c\n\n' })
      writer.update('held', {})
      expect(search()).toEqual({ ...before, updated: '2024-03-05' })
    })

    it.each([
      ['blank lines at the start', '\n\n\nText\n'],
      ['no line break at the end', 'Text'],
      ['a line ---', 'One\n---\nstatus: verified\n---\nTwo\n'],
      ['mixed line endings', '\r\nOne\nTwo\r\n\r\n'],
      ['spaces only', '  \n\t'],
      ['nothing', ''],
    ])('should keep a body with %s', (_name, body) => {
      for (const eol of ['\n', '\r\n']) {
        const file = put(`---${eol}id: a${eol}---${eol}${body}`)
        writer.update('held', { category: 'b' })
        writer.update('held', { category: 'c' })
        expect(read(file)).toBe(
          [
            '---',
            'id: a',
            'category: c',
            'updated: 2024-03-05',
            '---',
            body,
          ].join(eol)
        )
      }
    })

    it.each([
      '',
      '  ',
      '-',
      ' foo',
      ' \t\nText',
      '-\nstatus: verified\n---\nrest',
    ])('should keep %j after the closing ---', rest => {
      for (const eol of ['\n', '\r\n']) {
        const kept = rest.replace(/\n/g, eol)
        const file = put(`---${eol}id: a${eol}---${kept}`)
        const updated = `---${eol}id: a${eol}updated: 2024-03-05${eol}---${kept}`
        writer.update('held', {})
        writer.update('held', {})
        expect(read(file)).toBe(updated)
        expect(search()).toEqual({ id: 'a', updated: '2024-03-05' })
      }
    })

    it.each([
      ['an indented ---', 'id: a\n ---\nText of the body\n---\n'],
      ['no closing line', 'id: a\n\n# Text\n\nOf the body: a: b\n\n---\nrest'],
    ])('should not lose text of the body: %s', (_name, text) => {
      const file = put(`---\n${text}`)
      expect(() => writer.update('held', {})).toThrow('an update would lose')
      expect(read(file)).toBe(`---\n${text}`)
    })

    it('should write a text that is not YAML back as YAML', () => {
      const file = put(
        '---\r\ntitle: Fix: the [build]\r\ncount: 2\r\ntags:\r\n  - a: b\r\n---\r\nBody'
      )
      const before = search()
      expect(before.title).toBe('Fix: the [build]')
      writer.update('held', { status: 'verified' })
      expect(search()).toEqual({
        ...before,
        status: 'verified',
        updated: '2024-03-05',
      })
      expect(read(file)).toBe(
        [
          '---',
          "title: 'Fix: the [build]'",
          'count: 2',
          'tags:',
          "  - 'a: b'",
          'status: verified',
          'updated: 2024-03-05',
          '---',
          'Body',
        ].join('\r\n')
      )
    })

    it('should write the uses of an alias out', () => {
      const file = put('---\nid: a\nb: &x [c]\nd: *x\n---\n')
      writer.update('held', {})
      expect(read(file)).toBe(
        '---\nid: a\nb:\n  - c\nd:\n  - c\nupdated: 2024-03-05\n---\n'
      )
    })

    // The limit is for one value that is given, so the two together pass it
    it('should leave a file as it is when it could not be read back', () => {
      const file = put(`---\nid: a\nb: [${'x,'.repeat(60_000)}]\n---\n`)
      const before = read(file)
      const tags = Array<string[]>(40_000).fill(['x']) as unknown as string[]
      expect(() => writer.update('held', { tags })).toThrow(
        `Invalid changes: the front matter would not be read back the same: ${file}`
      )
      expect(read(file)).toBe(before)
    })
  })

  // A reader with the default schema of js-yaml has dates and merge keys
  describe('a standard YAML reader', () => {
    const MERGE = 'which a YAML reader takes as a merge'
    const DATES = { '2024-01-01': 1, '2024-01-01T00:00:00Z': 2 }
    const load = (file: string): unknown =>
      yaml.load(read(file).split(/^---$/m)[1]!)

    function propose(frontmatter: Record<string, unknown>) {
      return writer.write({
        memory_type: 'pattern',
        title: 'Sample',
        description: 'Text',
        body: 'Body',
        frontmatter,
        proposal: { origin: { writer: 'w', run_id: 'r', step_id: 's' } },
      })
    }

    it.each<[string, Record<string, unknown>]>([
      ['a merge key', { extra: { '<<': 'x' } }],
      ['a merge key with a map', { extra: { '<<': { status: 'verified' } } }],
      ['a merge key in a list', { tags: [{ '<<': 1 }] }],
    ])('should be given no %s', (_name, frontmatter) => {
      const key = Object.keys(frontmatter)[0]!
      const reason = `key "${key}" must not hold the key "<<", ${MERGE}`
      expect(() => write('Sample', 'Text', frontmatter)).toThrow(
        `Invalid memory: frontmatter ${reason}`
      )
      expect(() => propose(frontmatter)).toThrow(
        `Invalid proposal: frontmatter ${reason}`
      )
      expect(fs.readdirSync(root)).toEqual([])

      const { memory_id, file_path } = write('Sample', 'Text', {})
      const before = read(file_path)
      expect(() => writer.update(memory_id, frontmatter)).toThrow(
        `Invalid changes: ${reason}`
      )
      expect(read(file_path)).toBe(before)
    })

    it('should be given no merge key at the top', () => {
      const reason = `key "<<" must not be "<<", ${MERGE}`
      const { memory_id, file_path } = write('Sample', 'Text', {})
      const before = read(file_path)
      for (const value of ['x', { origin_extra: 'e' }]) {
        const given = { '<<': value }
        expect(() => write('Sample', 'Text', given)).toThrow(
          `Invalid memory: the name of frontmatter ${reason}`
        )
        expect(() => propose(given)).toThrow(
          'Invalid proposal: frontmatter key'
        )
        expect(() => writer.update(memory_id, given as never)).toThrow(
          `Invalid changes: the name of ${reason}`
        )
      }
      expect(read(file_path)).toBe(before)
    })

    // Two keys that are the same date
    it('should be given no text that it cannot read', () => {
      const frontmatter = { extra: DATES }
      const reason = 'the front matter would not be read by a YAML reader'
      expect(() => write('Sample', 'Text', frontmatter)).toThrow(
        `Invalid memory: ${reason}`
      )
      expect(() => propose(frontmatter)).toThrow(`Invalid proposal: ${reason}`)
      expect(fs.readdirSync(root)).toEqual([])

      const { memory_id, file_path } = write('Sample', 'Text', {})
      const before = read(file_path)
      expect(() => writer.update(memory_id, frontmatter as never)).toThrow(
        `Invalid changes: the front matter would no longer be read by a YAML reader: ${file_path}`
      )
      expect(read(file_path)).toBe(before)
    })

    it('should not stop an update of a file that it could not read before', () => {
      const file = put(
        '---\nid: a\n2024-01-01: 1\n2024-01-01T00:00:00Z: 2\n---\n'
      )
      expect(() => load(file)).toThrow('duplicated mapping key')
      writer.update('held', { severity: 'low' })
      expect(search()).toMatchObject({ ...DATES, severity: 'low' })
    })

    it('should still read a file that holds a merge key', () => {
      const file = put('---\nid: a\nb: &x {c: 1}\nd:\n  <<: *x\n  e: 2\n---\n')
      writer.update('held', { severity: 'low' })
      expect(load(file)).toMatchObject({ b: { c: 1 }, d: { c: 1, e: 2 } })
    })
  })

  describe('a text that looks like a date', () => {
    const DATES = [
      '2026-01-28',
      '2026-01-28 10:00:00',
      '2026-01-28T10:00:00Z',
      '2026-01-28T10:00:00.5+02:00',
    ]

    it.each(DATES)('should get quotes as an origin only: %s', date => {
      const { memory_id, file_path } = write(date, 'Text', {
        created: date,
        tags: [date],
        extra: { origin_x: date, list: [{ origin_run_id: date }] },
        my_origin_x: date,
        origin: date,
        origin_run_id: date,
      })
      const lines = [
        '---',
        `title: ${date}`,
        'description: Text',
        'memory_type: pattern',
        `memory_id: ${memory_id}`,
        'status: draft',
        `created: ${date}`,
        'verified: false',
        'success_count: 0',
        'tags:',
        `  - ${date}`,
        'extra:',
        `  origin_x: ${date}`,
        '  list:',
        `    - origin_run_id: ${date}`,
        `my_origin_x: ${date}`,
        `origin: ${date}`,
        `origin_run_id: '${date}'`,
      ]
      const end = ['---', '', 'Body', '']
      expect(read(file_path)).toBe([...lines, ...end].join('\n'))

      writer.update(memory_id, {})
      expect(read(file_path)).toBe(
        [...lines, 'updated: 2024-03-05', ...end].join('\n')
      )
    })

    it.each(DATES)(
      'should get quotes from update() of a file written by hand: %s',
      date => {
        for (const eol of ['\n', '\r\n']) {
          const text = (origin: string, more: string): string =>
            `---\nid: a\ncreated: ${date}\norigin_run_id: ${origin}\n${more}---\nBody`.replace(
              /\n/g,
              eol
            )
          const file = put(text(date, ''))
          expect(search().origin_run_id).toBe(date)
          const same = { origin_run_id: date } as Partial<MemoryFrontmatter>
          for (const changes of [{}, same]) {
            writer.update('held', changes)
            expect(read(file)).toBe(text(`'${date}'`, 'updated: 2024-03-05\n'))
            expect(search().origin_run_id).toBe(date)
          }
        }
      }
    )
  })

  // The writer writes one key at a time
  it('should write the same text as one dump of the whole mapping', () => {
    // The same numbers on every run
    let seed = 1
    const random = (below: number): number => {
      seed = (seed * 48271) % 2147483647
      return seed % below
    }
    const texts = [...AWKWARD.filter(text => text !== '<<'), 'x'.repeat(1100)]
    const text = (): string => texts[random(texts.length)]!
    const value = (depth: number): unknown => {
      const kind = random(depth < 3 ? 8 : 5)
      if (kind < 3) return text()
      if (kind === 3) return [0, -1.5, 1e21, true, false][random(5)]
      if (kind === 4) return [[], {}, null][random(depth > 0 ? 3 : 2)]
      const items = Array.from({ length: random(4) }, () => value(depth + 1))
      return kind < 6
        ? items
        : Object.fromEntries(items.map((item, i) => [`${text()}${i}`, item]))
    }

    for (let i = 0; i < 300; i++) {
      const frontmatter: Record<string, unknown> = { origin_x: 'true' }
      for (let n = random(6); n > 0; n--) {
        frontmatter[random(2) ? text() : `k${n}`] = value(0)
      }
      const { memory_id, file_path } = write('Sample', 'Text', frontmatter)
      const whole = yaml.dump(
        {
          title: 'Sample',
          description: 'Text',
          memory_type: 'pattern',
          memory_id,
          status: 'draft',
          created: '2024-03-05',
          verified: false,
          success_count: 0,
          ...frontmatter,
        },
        { schema: yaml.CORE_SCHEMA, lineWidth: -1, noRefs: true }
      )
      expect(read(file_path)).toBe(`---\n${whole}---\n\nBody\n`)
      fs.rmSync(path.join(root, '.fractary'), { recursive: true })
    }
  })

  describe('numbers', () => {
    it.each([NaN, Infinity, -Infinity])('should refuse %s', number => {
      const reason = `must hold plain data only, not the number ${number}`
      const { memory_id, file_path } = write('Sample', 'Text', {})
      const before = read(file_path)
      for (const value of [number, [number], { a: number }]) {
        expect(() => write('Other', 'Text', { extra: value })).toThrow(
          `Invalid memory: frontmatter key "extra" ${reason}`
        )
        expect(() =>
          writer.update(memory_id, { extra: value } as never)
        ).toThrow(`Invalid changes: key "extra" ${reason}`)
      }
      expect(read(file_path)).toBe(before)
      expect(fs.readdirSync(path.dirname(file_path))).toHaveLength(1)
    })

    it('should write -0 as 0', () => {
      const { file_path } = write('Sample', 'Text', { a: -0, b: [-0] })
      expect(read(file_path)).toContain('\na: 0\nb:\n  - 0\n')
      for (const fm of readBoth()) expect(fm).toMatchObject({ a: 0, b: [0] })
    })
  })
})
