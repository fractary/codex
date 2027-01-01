import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import yaml from 'js-yaml'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { MemoryCommitReader } from '../../../src/memory/commit-reader.js'
import {
  bodyAfterFrontmatter,
  parseFrontmatter,
} from '../../../src/memory/frontmatter.js'
import { MemorySearcher } from '../../../src/memory/searcher.js'
import { MemoryWriter } from '../../../src/memory/writer.js'
import type {
  MemoryFrontmatter,
  MemorySearchQuery,
} from '../../../src/memory/types.js'

// Parses the lines after a valid ID, and leaves that key out.
function parse(...lines: string[]): Record<string, unknown> {
  const text = ['---', 'id: x', ...lines, '---', '', 'Body', ''].join('\n')
  const { id, ...rest } = parseFrontmatter(text) as MemoryFrontmatter
  expect(id).toBe('x')
  return rest as unknown as Record<string, unknown>
}

// Plain texts that other YAML readers change
const CHANGED_BY_YAML = [
  ...['3.10', '1.0', '007', '017', '1e5', '1E5', '5e-7', '0x1F', '0o17'],
  ...['0b101', '1_000', '.5', '5.', '+5', '-0', '-0.0', '-2.5E-1'],
  ...['12345678901234567890', '99999999999999999999', '1e400'],
  ...['.inf', '-.inf', '.nan', 'True', 'TRUE', 'False', 'FALSE'],
  ...['~', 'Null', 'NULL'],
]

describe('memory/frontmatter', () => {
  describe('values as YAML gives them', () => {
    it.each([
      '2026-01-28',
      '2026-01-28T10:20:30Z',
      '2026-01-28 10:20:30',
      'yes',
      'no',
      'on',
      'off',
      'y',
      '1.2.3',
      '12:30',
    ])('should keep %s as a text', value => {
      expect(parse(`a: ${value}`)).toEqual({ a: value })
    })

    it.each<[string, unknown]>([
      ['true', true],
      ['false', false],
      ['null', null],
      ['', null],
      ['0', 0],
      ['15', 15],
      ['-3', -3],
      ['1.5', 1.5],
      ['-0.25', -0.25],
      ['9007199254740991', 9007199254740991],
      // As the writer gives them
      ['1e+21', 1e21],
      ['5.e-7', 5e-7],
    ])('should read %j as a value that is not a text', (text, expected) => {
      expect(parse(`a: ${text}`, `b: [${text || 'null'}]`)).toEqual({
        a: expected,
        b: [expected],
      })
    })

    // YAML readers take each of these for something else
    it.each(CHANGED_BY_YAML)('should keep %s as the text it is', text => {
      const kept = { a: text, b: [text], c: { d: text }, [text]: 1 }
      const lines = [`a: ${text}`, 'b:', `  - ${text}`, 'c:', `  d: ${text}`]
      expect(parse(...lines, `${text}: 1`)).toEqual(kept)
      // The fallback keeps a single value too
      expect(parse('bad: x: y', `a: ${text}`).a).toBe(text)
    })

    it('should read a number only from the text that the writer gives', () => {
      // A fixed seed (mulberry32), so that a failure comes back
      let seed = 1
      const random = (): number => {
        seed = (seed + 0x6d2b79f5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
      }
      const pick = (from: string): string => from[(random() * from.length) | 0]!
      const view = new DataView(new ArrayBuffer(8))
      const double = (): number => {
        view.setUint32(0, random() * 2 ** 32)
        view.setUint32(4, random() * 2 ** 32)
        return view.getFloat64(0)
      }
      const written = (value: unknown): string =>
        yaml.dump(value, { schema: yaml.CORE_SCHEMA }).trimEnd()

      const numbers = [5e-324, 1.7976931348623157e308, 1e21, 1e-7, 2 ** 53, 0]
      for (let i = 0; i < 2000; i++) {
        const digits = 10 ** ((random() * 23) | 0)
        numbers.push(double(), Math.round(random() * digits), random() * 100)
        numbers.push(-Math.round(random() * digits), (random() * 1e4) / 100)
      }
      for (const number of numbers.filter(n => Number.isFinite(n) && n !== 0)) {
        expect(parse(`a: ${written(number)}`).a).toBe(number)
      }

      let read = 0
      for (let i = 0; i < 10_000; i++) {
        const length = 1 + ((random() * 6) | 0)
        const text = Array.from({ length }, () => pick('00123579.-+e_x')).join(
          ''
        )
        // A lone dash, and three of them, are not plain texts
        if (/^-+$/.test(text)) continue
        const value = parse(`a: ${text}`).a
        if (typeof value === 'number') {
          read++
          expect(written(value)).toBe(text)
        } else {
          expect(value).toBe(text)
        }
      }
      expect(read).toBeGreaterThan(500)
    })

    it('should follow the tag of a value', () => {
      expect(
        parse('a: !!str 5', 'b: !!int 5', 'c: !!float 1.5', 'd: !!null')
      ).toEqual({ a: '5', b: 5, c: 1.5, d: null })
    })

    it('should read no merge key', () => {
      expect(parse('a: &x {b: 1}', 'c:', '  <<: *x')).toEqual({
        a: { b: 1 },
        c: { '<<': { b: 1 } },
      })
    })

    it('should read quoted values as texts', () => {
      expect(
        parse('a: "5"', "b: 'true'", 'c: "null"', 'd: "~"', 'e: ""')
      ).toEqual({ a: '5', b: 'true', c: 'null', d: '~', e: '' })
    })

    it('should resolve the escapes of double and single quotes', () => {
      expect(
        parse('a: "say \\"x\\"\\n\\u00e9 C:\\\\temp"', "b: 'it''s \\n'")
      ).toEqual({ a: 'say "x"\n\u00e9 C:\\temp', b: "it's \\n" })
    })

    it('should drop comments and keep a hash inside a word', () => {
      expect(parse('a: one # note', 'b: issue#12', 'c: "x # y"')).toEqual({
        a: 'one',
        b: 'issue#12',
        c: 'x # y',
      })
    })

    it('should read inline lists and maps', () => {
      expect(parse('a: [x, "y, z", 3, []]', 'b: {c: 1, d: [e]}')).toEqual({
        a: ['x', 'y, z', 3, []],
        b: { c: 1, d: ['e'] },
      })
    })

    it('should read nested maps and lists of maps', () => {
      expect(
        parse('a:', '  b:', '    c: d', 'e:', '  - f: 1', '    g: 2', '  -')
      ).toEqual({ a: { b: { c: 'd' } }, e: [{ f: 1, g: 2 }, null] })
    })

    it('should read block scalars with their signs', () => {
      expect(
        parse('a: |-', '  one', '  # two', 'b: >+', '  one', '  two', '')
      ).toEqual({ a: 'one\n# two', b: 'one two\n\n' })
    })

    it('should read any key', () => {
      expect(parse('a-b: 1', 'a.b: 2', 'a b: 3', '"c: d": 4', '5: 6')).toEqual({
        'a-b': 1,
        'a.b': 2,
        'a b': 3,
        'c: d': 4,
        5: 6,
      })
    })

    it('should read keys that every object has as keys only', () => {
      const parsed = parse('__proto__: {title: y}', 'toString: 1')
      expect(Object.keys(parsed)).toEqual(['__proto__', 'toString'])
      expect(parsed.title).toBeUndefined()
      expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype)
    })

    it('should use an alias', () => {
      expect(parse('a: &list [x, y]', 'b: *list')).toEqual({
        a: ['x', 'y'],
        b: ['x', 'y'],
      })
    })
  })

  // Read line by line, with the values that the reader before YAML gave
  describe('text that is not YAML', () => {
    it.each<[string, string[], Record<string, unknown>]>([
      [
        'an unquoted ": "',
        ['title: Fix: the build', 'count: 2'],
        { title: 'Fix: the build', count: 2 },
      ],
      ['a duplicated key', ['a: 1', 'a: 2'], { a: 2 }],
      [
        'a tab indent',
        ['tags:', '\t- one', '\t- two'],
        { tags: ['one', 'two'] },
      ],
      ['a quote that is not closed', ['a: "one', 'b: 1'], { a: '"one', b: 1 }],
      ['a bracket that is not closed', ['a: [x', 'b: 1'], { a: '[x', b: 1 }],
      ['a text after a bracket', ['a: [x] fails'], { a: '[x] fails' }],
      ['a text that starts with *', ['a: *.ts files'], { a: '*.ts files' }],
      ['a text that starts with @', ['a: @types'], { a: '@types' }],
      ['an unknown tag', ['a: !x 1'], { a: '!x 1' }],
    ])('should read %s', (_name, lines, expected) => {
      expect(parse(...lines)).toEqual(expected)
    })

    it('should keep to the entry rule', () => {
      expect(parseFrontmatter('---\na: b: c\n---\n')).toBeNull()
      expect(parseFrontmatter('---\ntitle: b: c\n---\n')).toEqual({
        title: 'b: c',
      })
    })

    it('should read CRLF line endings', () => {
      expect(
        parseFrontmatter('---\r\ntitle: a: b\r\ntags:\r\n  - x\r\n---\r\n')
      ).toEqual({ title: 'a: b', tags: ['x'] })
    })

    // Expected: what YAML gives for the line alone.
    it.each<[string, string[], Record<string, unknown>]>([
      ['a quoted number is a number', ['a: "123"'], { a: 123 }],
      ['a quoted "true" is a boolean', ['a: "true"'], { a: true }],
      ['a quoted "null" is null', ['a: "null"'], { a: null }],
      ['an escaped quote keeps its \\', ['a: "x \\"y\\""'], { a: 'x \\"y\\"' }],
      ['a comment is part of the value', ['a: 5 # x'], { a: '5 # x' }],
      ['a comment is part of the item', ['a:', '- x # y'], { a: ['x # y'] }],
      ['an inline list is a text', ['a: [x, y]'], { a: '[x, y]' }],
      ['an empty item ends the list', ['a:', '- x', '-', '- y'], { a: ['x'] }],
      ['a key with no value is a list', ['a:'], { a: [] }],
      ['a nested key is a top-level key', ['a:', '  b: 1'], { a: [], b: 1 }],
      ['a block scalar is its sign', ['a: |', '  b: 1'], { a: '|', b: 1 }],
      ['a key with a dash is dropped', ['a-b: 1'], {}],
    ])('DEFECT: in such a text %s', (_name, lines, expected) => {
      expect(parse('bad: x: y', ...lines)).toEqual({ bad: 'x: y', ...expected })
    })
  })

  // YAML takes these, but the JSON of the stored index cannot hold them
  describe('aliases', () => {
    it('should read a list that holds itself line by line', () => {
      expect(parse('a: &a [*a]')).toEqual({ a: '&a [*a]' })
    })

    it('should read a text that aliases make huge line by line', () => {
      const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]']
      for (let i = 1; i < 12; i++) {
        const items = Array(10)
          .fill(`*a${i - 1}`)
          .join(', ')
        lines.push(`a${i}: &a${i} [${items}]`)
      }
      expect(parse(...lines).a0).toBe('&a0 [x, x, x, x, x, x, x, x, x, x]')
    })
  })

  describe('what is an entry', () => {
    it.each(['- title: x', '[title]', 'title', '5', 'null', '# title: x', ''])(
      'should not accept a block of %j',
      block => {
        expect(parseFrontmatter(`---\n${block}\n---\n`)).toBeNull()
      }
    )

    it.each(['title', 'memory_id', 'id'])('should accept %s alone', key => {
      expect(parseFrontmatter(`---\n${key}: a\n---\n`)).toEqual({ [key]: 'a' })
    })

    it.each([
      'a: b',
      'title:',
      'title: ""',
      'id: 0',
      'id: null',
      'x:\n  id: 1',
    ])('should not accept %j, which names none of them', block => {
      expect(parseFrontmatter(`---\n${block}\n---\n`)).toBeNull()
    })
  })

  describe('closing line', () => {
    it.each<[string, string, Record<string, unknown> | null, string]>([
      ['---', '---\nid: a\n---\nBody\n', { id: 'a' }, 'Body\n'],
      ['--- at the end', '---\nid: a\n---', { id: 'a' }, ''],
      [
        'CRLF',
        '---\r\nid: a\r\ntags: [x]\r\n---\r\n\r\nBody\r\n',
        { id: 'a', tags: ['x'] },
        '\r\nBody\r\n',
      ],
      [
        'an indented --- before it',
        '---\nid: a\nb: |\n  ---\n---\nBody',
        { id: 'a', b: '---\n' },
        'Body',
      ],
      [
        'a later ---',
        '---\nid: a\n---\n---\nid: b\n---\n',
        { id: 'a' },
        '---\nid: b\n---\n',
      ],
      // Nothing is between the two lines, whatever follows
      ['an empty block', '---\n---\nid: a\n---\n', null, 'id: a\n---\n'],
    ])('should be found: %s', (_name, text, frontmatter, body) => {
      expect(parseFrontmatter(text)).toEqual(frontmatter)
      expect(bodyAfterFrontmatter(text)).toBe(body)
    })

    // Closing early loses nothing, because the rest is body. Closing late
    // would read text of the body as keys.
    it.each(['  ', ' \t', '-', '---', 'x', 'x: 1', ' note', '- note'])(
      'should be a line that starts with ---, also with %j after it',
      rest => {
        for (const eol of ['\n', '\r\n']) {
          const after = `${rest}${eol}status: verified${eol}---${eol}Body`
          const text = `---${eol}id: a${eol}---${after}`
          expect(parseFrontmatter(text)).toEqual({ id: 'a' })
          expect(bodyAfterFrontmatter(text)).toBe(after)
        }
        expect(bodyAfterFrontmatter(`---\nid: a\n---${rest}`)).toBe(rest)
      }
    )

    it.each([
      '---\nid: a\n',
      '---\nid: a\n ---\nBody\n',
      '\n---\nid: a\n---\n',
      'id: a\n---\n',
      '',
    ])('should not be found in %j', text => {
      expect(parseFrontmatter(text)).toBeNull()
      expect(bodyAfterFrontmatter(text)).toBe(text)
    })
  })

  describe('through the searcher, the commit reader and the writer', () => {
    let root: string

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-yaml-'))
    })

    afterEach(() => {
      fs.rmSync(root, { recursive: true, force: true })
    })

    function put(name: string, ...lines: string[]): void {
      const dir = path.join(root, '.fractary/codex/memory/pattern')
      fs.mkdirSync(dir, { recursive: true })
      const text = ['---', ...lines, '---', '', 'Body', ''].join('\n')
      fs.writeFileSync(path.join(dir, `${name}.md`), text, 'utf-8')
    }

    function commit(): void {
      const settings = ['-c', 'user.name=Test', '-c', 'user.email=t@localhost']
      const git = (...args: string[]): void => {
        execFileSync(
          'git',
          [...settings, '-c', 'commit.gpgsign=false', ...args],
          {
            cwd: root,
            stdio: 'pipe',
          }
        )
      }
      git('init', '-q')
      git('add', '-A')
      git('commit', '-q', '-m', 'Add entries')
    }

    // Front matter and score from the files, from the stored index, and from
    // a commit
    function searchAll(query: MemorySearchQuery): Array<Array<unknown>> {
      const searcher = new MemorySearcher(root)
      const fromFiles = searcher.search(query)
      const fromIndex = searcher.search(query)
      const fromCommit = new MemoryCommitReader(root).search({
        ...query,
        at: 'HEAD',
      })
      return [fromFiles, fromIndex, fromCommit].map(results =>
        results.map(r => [r.entry.frontmatter, r.score])
      )
    }

    it.each<[string, string[], Record<string, unknown>]>([
      [
        'YAML',
        ['a: "5"', 'b: [x, y]', 'c: {d: e} # note', 'f: |', '  g: h'],
        { a: '5', b: ['x', 'y'], c: { d: 'e' }, f: 'g: h\n' },
      ],
      ['a text that is not YAML', ['a: b: c'], { a: 'b: c' }],
    ])('should read %s the same', (_name, lines, expected) => {
      put('a', 'id: a', ...lines)
      commit()

      const result = [[{ id: 'a', ...expected }, 10]]
      expect(searchAll({})).toEqual([result, result, result])
    })

    it('should score a list item that YAML reads as a number', () => {
      put('a', 'id: a', 'symptoms:', '  - 404', 'keywords: [404]')
      commit()

      const scores = searchAll({ text: 'error 404' }).map(r => r[0]![1])
      expect(scores).toEqual([30, 30, 30])
    })

    // YAML reads such an item as a map with one key
    it('should take an item "key: value" as that text', () => {
      const text = 'TypeError: x is not a function'
      for (const key of ['symptoms', 'keywords', 'tags', 'phases', 'agents']) {
        put(key, `id: ${key}`, `${key}:`, `  - ${text}`, '  - count: 5')
      }
      commit()

      const ids = (query: MemorySearchQuery): unknown[] =>
        searchAll(query).map(results =>
          results.map(r => (r[0] as MemoryFrontmatter).id)
        )
      const three = (id: string): string[][] => [[id], [id], [id]]
      expect(ids({ tags: [text] })).toEqual(three('tags'))
      expect(ids({ tags: ['count: 5'] })).toEqual(three('tags'))
      expect(ids({ phase: text })).toEqual(three('phases'))
      expect(ids({ agent: text })).toEqual(three('agents'))
      for (const results of searchAll({
        text: `typeerror: x is not a function`,
      })) {
        expect(results.slice(0, 2).map(r => r[1])).toEqual([25, 15])
        expect(results[0]![0]).toEqual({
          id: 'symptoms',
          symptoms: [{ TypeError: 'x is not a function' }, { count: 5 }],
        })
      }
    })

    it.each(['{a: b, c: d}', '{a: [b]}', '{a: {b: c}}', '{a: []}', '{}'])(
      'should give no text to the item %s',
      item => {
        put('a', 'id: a', `tags: [${item}]`, `symptoms: [${item}]`)
        commit()

        expect(searchAll({ tags: ['a: b'] })).toEqual([[], [], []])
        const scores = searchAll({ text: 'a' }).map(r => r[0]![1])
        expect(scores).toEqual([10, 10, 10])
      }
    )

    it.each([
      'many',
      '-.inf',
      '.inf',
      '.nan',
      '{toString: 1, valueOf: 1}',
      '',
      '[{}]',
      '[.inf]',
    ])('should count a success count of %j as 0', value => {
      put('a', 'id: a', `success_count: ${value}`)
      commit()

      expect(searchAll({}).map(r => r[0]![1])).toEqual([10, 10, 10])
    })

    // String() throws on a map with such keys
    it('should pass over a map where a text or a list is expected', () => {
      const map = '{toString: 1, valueOf: 1}'
      const keys = [
        'memory_type',
        'memory_id',
        'title',
        'description',
        'status',
        'category',
        'phase',
        'agents',
      ]
      const lines = keys.map(key => `${key}: ${map}`)
      for (const key of ['symptoms', 'keywords', 'tags', 'phases']) {
        lines.push(`${key}: [${map}, null, [x]]`)
      }
      put('a', 'id: a', 'type: pattern', ...lines)
      put('b', 'id: b', 'type: pattern', 'title: B')
      commit()

      for (const query of [
        { phase: 'x' },
        { agent: 'x' },
        { tags: ['x'] },
        { category: 'x' },
        { statuses: ['draft' as const] },
      ]) {
        expect(searchAll(query)).toEqual([[], [], []])
      }
      const query = { memory_type: 'pattern' as const, text: 'x' }
      expect(searchAll(query).map(r => r.length)).toEqual([2, 2, 2])

      const writer = new MemoryWriter(root)
      const memory = {
        memory_type: 'pattern' as const,
        title: 'New',
        description: 'New',
        body: 'Body',
        frontmatter: { title: 'New', symptoms: ['x'] },
      }
      expect(writer.write(memory).deduplicated).toBe(false)
      const origin = { writer: 'w', run_id: 'r', step_id: 's' }
      for (const at of [undefined, 'HEAD']) {
        const result = writer.write({
          ...memory,
          title: 'Other',
          frontmatter: { symptoms: ['x'] },
          proposal: { origin, at, dir: `out-${at}` },
        })
        expect(result.deduplicated).toBe(false)
      }
    })

    it.each([
      ['TypeError:', { TypeError: null }],
      ['exit code: 007', { 'exit code': '007' }],
      ['python: 3.10', { python: '3.10' }],
      ['Error: 1e5', { Error: '1e5' }],
      ['result: ~', { result: '~' }],
      ['count: 5', { count: 5 }],
      ['ok: true', { ok: true }],
    ])('should find the item %s by its text', (text, held) => {
      put('a', 'id: a', 'symptoms:', `  - ${text}`, 'tags:', `  - ${text}`)
      commit()

      const frontmatter = { id: 'a', symptoms: [held], tags: [held] }
      const result = [[frontmatter, 10]]
      expect(searchAll({ tags: [text] })).toEqual([result, result, result])
      const scores = searchAll({ text }).map(r => r[0]![1])
      expect(scores).toEqual([25, 25, 25])

      new MemoryWriter(root).update('a', { severity: 'low' })
      commit()
      expect(searchAll({ tags: [text] }).map(r => r.length)).toEqual([1, 1, 1])
    })

    // The writer before YAML wrote these with no quotes
    it.each(CHANGED_BY_YAML)('should find the plain value %s', text => {
      const lines = [`category: ${text}`, 'tags:', `  - ${text}`]
      put('a', `id: ${text}`, `origin_run_id: ${text}`, ...lines)
      commit()
      const held = {
        id: text,
        origin_run_id: text,
        category: text,
        tags: [text],
      }
      const check = (expected: Record<string, unknown>): void => {
        for (const query of [{}, { tags: [text] }, { category: text }]) {
          const found = searchAll(query).map(results => results.map(r => r[0]))
          expect(found).toEqual([[expected], [expected], [expected]])
        }
      }
      check(held)

      const writer = new MemoryWriter(root)
      writer.update('a', { severity: 'low', id: text } as never)
      commit()
      const updated = new Date().toISOString().split('T')[0]
      check({ ...held, severity: 'low', updated })
      expect(() => writer.update('a', { origin_run_id: 'b' } as never)).toThrow(
        'key "origin_run_id" cannot be changed'
      )
    })

    // Every item is compared, also one that is no text
    it.each([
      ['- 404', '404', true],
      ['- 404', '405', false],
      ['- a: b', 'slow', false],
      ['- Error: no module', 'Error: no module', true],
      ['- TypeError:', 'TypeError:', true],
      ['- exit code: 007', 'exit code: 007', true],
      ['- {a: b, c: d}', 'a: b', false],
      ['- [a]', 'slow', false],
    ])('should compare the symptom %j with %j', (item, symptom, duplicate) => {
      put(
        'a',
        'id: a',
        'type: pattern',
        'title: Slow',
        'symptoms:',
        `  ${item}`
      )

      const origin = { writer: 'w', run_id: 'r', step_id: 's' }
      const memory = {
        memory_type: 'pattern' as const,
        title: 'Slow',
        description: 'Slow',
        body: 'Body',
      }
      const proposed = new MemoryWriter(root).write({
        ...memory,
        frontmatter: { symptoms: [symptom] },
        proposal: { origin, dir: 'out' },
      })
      expect(proposed.deduplicated).toBe(duplicate)
      const written = new MemoryWriter(root).write({
        ...memory,
        frontmatter: { title: 'Slow', symptoms: [symptom] },
      })
      expect(written.deduplicated).toBe(duplicate)
    })
  })
})
