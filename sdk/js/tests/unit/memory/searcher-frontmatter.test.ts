import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MemorySearcher } from '../../../src/memory/searcher.js'

// The parser is private, so each test writes a file and reads what a search
// returns for it.
describe('memory/searcher front matter', () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-parse-'))
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  // Returns null when the file is not accepted as an entry.
  function parseFile(content: string): Record<string, unknown> | null {
    const dir = path.join(root, '.fractary/codex/memory/pattern')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'entry.md'), content, 'utf-8')

    const results = new MemorySearcher(root).search({})
    if (results.length === 0) return null
    return results[0]!.entry.frontmatter as unknown as Record<string, unknown>
  }

  // Parses the lines after a valid memory_id, and leaves that key out.
  function parse(...lines: string[]): Record<string, unknown> {
    const parsed = parseFile(
      ['---', 'memory_id: entry', ...lines, '---', '', 'Body', ''].join('\n')
    )
    const { memory_id, ...rest } = parsed!
    expect(memory_id).toBe('entry')
    return rest
  }

  describe('single values', () => {
    it('should read plain strings and trim them', () => {
      expect(parse('category: build', 'title:   Missing module   ')).toEqual({
        category: 'build',
        title: 'Missing module',
      })
    })

    // With no space after the colon the text is not YAML: the fallback reads it
    it('should accept no space, or space, around the colon', () => {
      expect(parse('category:build', 'severity : high')).toEqual({
        category: 'build',
        severity: 'high',
      })
    })

    it('should strip double and single quotes', () => {
      expect(parse('a: "two words"', "b: 'two words'", 'c: ""')).toEqual({
        a: 'two words',
        b: 'two words',
        c: '',
      })
    })

    it('should leave quotes that do not surround the value', () => {
      expect(parse('a: the "main" module', `b: "mixed'`)).toEqual({
        a: 'the "main" module',
        b: `"mixed'`,
      })
    })

    it('should read integers, negatives and floats as numbers', () => {
      expect(parse('a: 12', 'b: -3', 'c: 0.75', 'd: -1.5', 'e: 0')).toEqual({
        a: 12,
        b: -3,
        c: 0.75,
        d: -1.5,
        e: 0,
      })
    })

    it('should read true, false and null', () => {
      expect(parse('a: true', 'b: false', 'c: null')).toEqual({
        a: true,
        b: false,
        c: null,
      })
    })

    it('should keep dates and versions as strings', () => {
      expect(parse('created: 2026-01-02', 'v: 1.2.3')).toEqual({
        created: '2026-01-02',
        v: '1.2.3',
      })
    })

    // An unquoted ": " is not YAML: the fallback reads it
    it('should keep ": " and "#" inside a value', () => {
      expect(
        parse('a: Error: no module', 'b: "Error: no module"', 'c: issue#12')
      ).toEqual({
        a: 'Error: no module',
        b: 'Error: no module',
        c: 'issue#12',
      })
    })

    it('should read a quoted "123" as a string', () => {
      expect(parse('a: "123"', "b: '1.50'")).toEqual({ a: '123', b: '1.50' })
    })

    it('should read a quoted "true" as a string', () => {
      expect(parse('a: "true"', "b: 'false'")).toEqual({
        a: 'true',
        b: 'false',
      })
    })

    it('should read a quoted "null" as a string', () => {
      expect(parse('a: "null"')).toEqual({ a: 'null' })
    })

    it('should unescape escaped quotes', () => {
      expect(parse('a: "a \\"main\\" module"', "b: 'it''s'")).toEqual({
        a: 'a "main" module',
        b: "it's",
      })
    })

    it('should drop a comment after a value', () => {
      expect(
        parse('status: verified # checked', 'a: 5 # five', 'b: "x" # note')
      ).toEqual({
        status: 'verified',
        a: 5,
        b: 'x',
      })
    })
  })

  describe('lists', () => {
    it('should read block lists, indented or not', () => {
      expect(parse('tags:', '  - one', '  - two', 'phases:', '- a')).toEqual({
        tags: ['one', 'two'],
        phases: ['a'],
      })
    })

    it('should strip quotes from items', () => {
      expect(parse('tags:', '  - "one: 1"', "  - 'two'")).toEqual({
        tags: ['one: 1', 'two'],
      })
    })

    it('should read items as it reads single values', () => {
      expect(
        parse('tags:', '  - 1', '  - true', '  - null', '  - "1"')
      ).toEqual({ tags: [1, true, null, '1'] })
    })

    it('should skip blank lines and comment lines between items', () => {
      expect(parse('tags:', '  - one', '', '  # note', '  - two')).toEqual({
        tags: ['one', 'two'],
      })
    })

    it('should read [] as an empty list', () => {
      expect(parse('tags: []', 'category: build')).toEqual({
        tags: [],
        category: 'build',
      })
    })

    it('should read an inline list as a list', () => {
      expect(parse('tags: [a, b]')).toEqual({ tags: ['a', 'b'] })
    })

    it('should drop a comment after an item', () => {
      expect(parse('tags:', '  - one # first')).toEqual({ tags: ['one'] })
    })

    it('should read an empty item as null and keep the rest', () => {
      expect(parse('tags:', '  - one', '  -', '  - two')).toEqual({
        tags: ['one', null, 'two'],
      })
    })

    it('should read a key with no value as null', () => {
      expect(parse('category:', 'status: draft', 'severity:')).toEqual({
        category: null,
        status: 'draft',
        severity: null,
      })
    })
  })

  describe('structure', () => {
    it('should skip blank lines and comment lines', () => {
      expect(parse('', '# note: not a key', '  # note', 'a: 1')).toEqual({
        a: 1,
      })
    })

    // A duplicate key is not YAML: the fallback reads it
    it('should take the last value of a duplicate key', () => {
      expect(parse('a: 1', 'a: 2', 'tags:', '  - x', 'tags: y')).toEqual({
        a: 2,
        tags: 'y',
      })
    })

    it('should keep nested keys nested', () => {
      expect(parse('meta:', '  owner: x')).toEqual({ meta: { owner: 'x' } })
    })

    it('should keep a top-level key beside a nested key of that name', () => {
      expect(parse('status: verified', 'review:', '  status: draft')).toEqual({
        status: 'verified',
        review: { status: 'draft' },
      })
    })

    it.each([
      ['|', 'First line\nSecond line\n'],
      ['>', 'First line Second line\n'],
    ])('should read the lines of a multi-line string with %s', (sign, text) => {
      expect(parse(`a: ${sign}`, '  First line', '  Second line')).toEqual({
        a: text,
      })
    })

    it('should keep a "key: value" line in a multi-line string as text', () => {
      expect(parse('a: |', '  status: verified')).toEqual({
        a: 'status: verified\n',
      })
    })

    it('should keep keys with a dash or a dot', () => {
      expect(
        parse('my-key: 1', 'my.key: 2', 'my-list:', '  - x', 'my_key: 3')
      ).toEqual({ 'my-key': 1, 'my.key': 2, 'my-list': ['x'], my_key: 3 })
    })

    it('should read CRLF line endings', () => {
      expect(
        parseFile(
          '---\r\nmemory_id: a\r\ntags:\r\n  - x\r\ncount: 2\r\n---\r\n\r\nBody\r\n'
        )
      ).toEqual({ memory_id: 'a', tags: ['x'], count: 2 })
    })

    it('should stop at the first closing line', () => {
      expect(
        parseFile('---\nid: a\n---\n\nBody\n\n---\nid: b\nx: 1\n---\n')
      ).toEqual({ id: 'a' })
    })

    // Closing early loses nothing, because the rest is body. Closing late would
    // read text of the body as keys.
    it('a line that only starts with --- closes the block', () => {
      expect(parseFile('---\nid: a\n---- note\nx: 1\n---\n')).toEqual({
        id: 'a',
      })
    })

    it('should not accept a blank line before the first ---', () => {
      expect(parseFile('\n---\nid: a\n---\n')).toBeNull()
    })

    it('should not accept front matter that is never closed', () => {
      expect(parseFile('---\nid: a\n')).toBeNull()
    })
  })

  describe('keys that make an entry valid', () => {
    it.each(['title', 'memory_id', 'id'])('should accept %s alone', key => {
      expect(parseFile(`---\n${key}: a\n---\n`)).toEqual({ [key]: 'a' })
    })

    it('should not accept an entry with none of them', () => {
      expect(parseFile('---\nstatus: draft\ntype: pattern\n---\n')).toBeNull()
    })

    it('should not accept an entry whose only one is an empty string', () => {
      expect(parseFile('---\ntitle: ""\n---\n')).toBeNull()
    })

    it('should not accept an entry whose only one has no value', () => {
      expect(parseFile('---\ntitle:\n---\n')).toBeNull()
    })
  })
})
