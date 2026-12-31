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

    it('should keep ": " and "#" inside a value', () => {
      expect(
        parse('a: Error: no module', 'b: "Error: no module"', 'c: issue#12')
      ).toEqual({
        a: 'Error: no module',
        b: 'Error: no module',
        c: 'issue#12',
      })
    })

    // Expected: quotes make the value a string.
    it('DEFECT: a quoted "123" is read as a number', () => {
      expect(parse('a: "123"', "b: '1.50'")).toEqual({ a: 123, b: 1.5 })
    })

    // Expected: quotes make the value a string.
    it('DEFECT: a quoted "true" is read as a boolean', () => {
      expect(parse('a: "true"', "b: 'false'")).toEqual({ a: true, b: false })
    })

    // Expected: quotes make the value a string.
    it('DEFECT: a quoted "null" is read as null', () => {
      expect(parse('a: "null"')).toEqual({ a: null })
    })

    // Expected: the escape is resolved, giving a "main" module and it's.
    it('DEFECT: escaped quotes are not unescaped', () => {
      expect(parse('a: "a \\"main\\" module"', "b: 'it''s'")).toEqual({
        a: 'a \\"main\\" module',
        b: "it''s",
      })
    })

    // Expected: the comment is dropped.
    it('DEFECT: a comment after a value becomes part of the value', () => {
      expect(
        parse('status: verified # checked', 'a: 5 # five', 'b: "x" # note')
      ).toEqual({
        status: 'verified # checked',
        a: '5 # five',
        b: '"x" # note',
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

    it('should keep every item a string', () => {
      expect(parse('tags:', '  - 1', '  - true', '  - null')).toEqual({
        tags: ['1', 'true', 'null'],
      })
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

    // Expected: ['a', 'b'].
    it('DEFECT: an inline list is read as a string', () => {
      expect(parse('tags: [a, b]')).toEqual({ tags: '[a, b]' })
    })

    // Expected: the comment is dropped.
    it('DEFECT: a comment after an item becomes part of the item', () => {
      expect(parse('tags:', '  - one # first')).toEqual({
        tags: ['one # first'],
      })
    })

    // Expected: the items after the empty one are kept.
    it('DEFECT: an empty item ends the list and drops the rest', () => {
      expect(parse('tags:', '  - one', '  -', '  - two')).toEqual({
        tags: ['one'],
      })
    })

    // Expected: null, or no key; the text fields are not lists.
    it('DEFECT: a key with no value is read as an empty list', () => {
      expect(parse('category:', 'status: draft', 'severity:')).toEqual({
        category: [],
        status: 'draft',
        severity: [],
      })
    })
  })

  describe('structure', () => {
    it('should skip blank lines and comment lines', () => {
      expect(parse('', '# note: not a key', '  # note', 'a: 1')).toEqual({
        a: 1,
      })
    })

    it('should take the last value of a duplicate key', () => {
      expect(parse('a: 1', 'a: 2', 'tags:', '  - x', 'tags: y')).toEqual({
        a: 2,
        tags: 'y',
      })
    })

    // Expected: { meta: { owner: 'x' } }, or the nested keys left out.
    it('DEFECT: nested keys are read as top-level keys', () => {
      expect(parse('meta:', '  owner: x')).toEqual({ meta: [], owner: 'x' })
    })

    // Expected: the top-level status stays verified.
    it('DEFECT: a nested key overwrites the top-level key of that name', () => {
      expect(parse('status: verified', 'review:', '  status: draft')).toEqual({
        status: 'draft',
        review: [],
      })
    })

    // Expected: the lines of the block are the value.
    it.each(['|', '>'])(
      'DEFECT: a multi-line string with %s keeps only the sign',
      sign => {
        expect(parse(`a: ${sign}`, '  First line', '  Second line')).toEqual({
          a: sign,
        })
      }
    )

    // Expected: the line stays part of the text.
    it('DEFECT: a "key: value" line in a multi-line string becomes a key', () => {
      expect(parse('a: |', '  status: verified')).toEqual({
        a: '|',
        status: 'verified',
      })
    })

    // Expected: the keys are kept.
    it('DEFECT: keys with a dash or a dot are dropped', () => {
      expect(
        parse('my-key: 1', 'my.key: 2', 'my-list:', '  - x', 'my_key: 3')
      ).toEqual({ my_key: 3 })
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

    // Expected: only a line that is exactly --- closes the block.
    it('DEFECT: a line that only starts with --- closes the block', () => {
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

    // Expected: a key with no value does not make an entry valid.
    it('DEFECT: a title with no value makes the entry valid', () => {
      expect(parseFile('---\ntitle:\n---\n')).toEqual({ title: [] })
    })
  })
})
