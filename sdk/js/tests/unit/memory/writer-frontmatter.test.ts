import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import yaml from 'js-yaml'
import { MemoryWriter } from '../../../src/memory/writer.js'
import type { MemoryFrontmatter } from '../../../src/memory/types.js'

// The serializer is private. It is reached by write(), and by update() on a
// file written by hand.
describe('memory/writer front matter', () => {
  const ID = 'MEM-PT-001-sample'
  let tempDir: string
  let file: string
  let writer: MemoryWriter

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-fm-'))
    file = path.join(tempDir, '.fractary/codex/memory/pattern', `${ID}.md`)
    writer = new MemoryWriter(tempDir)
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  function read(): string {
    return fs.readFileSync(file, 'utf-8')
  }

  // The front matter lines that write() makes for the given keys
  function serialize(values: Record<string, unknown>): string {
    writer.write({
      memory_type: 'pattern',
      title: 'Sample',
      description: 'Text',
      body: 'Body',
      frontmatter: values as Partial<MemoryFrontmatter>,
    })
    const text = read()
    const start =
      text.indexOf('success_count: 0\n') + 'success_count: 0\n'.length
    return text.slice(start, text.lastIndexOf('\n---\n\nBody\n'))
  }

  // Write the front matter by hand
  function put(front: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `---\n${front}\n---\n\nBody\n`, 'utf-8')
  }

  // The front matter after update(), without the updated line
  function update(changes: Record<string, unknown> = {}): string {
    writer.update(ID, changes as Partial<MemoryFrontmatter>)
    const text = read()
    return text
      .slice('---\n'.length, text.lastIndexOf('\n---\n'))
      .replace(/\n?updated: \d{4}-\d{2}-\d{2}$/, '')
  }

  function rewrite(front: string): string {
    put(front)
    return update()
  }

  describe('serializer: strings', () => {
    it.each([
      ['plain text', 'plain text', 'key: plain text'],
      ['a colon', 'a: b', "key: 'a: b'"],
      ['a colon with no space', 'a:b', 'key: a:b'],
      ['a double quote', 'say "hi"', 'key: say "hi"'],
      ['a single quote', "can't", "key: can't"],
      ['a hash', 'fix #12', "key: 'fix #12'"],
      ['a backslash', 'a\\b', 'key: a\\b'],
      ['spaces at the ends', '  a  ', "key: '  a  '"],
      ['a dash rule inside a line', 'a --- b', 'key: a --- b'],
      ['an empty string', '', "key: ''"],
      ['a date', '2026-01-28', 'key: 2026-01-28'],
      ['a word that YAML 1.1 reads as a boolean', 'yes', "key: 'yes'"],
      ['a tab', 'a\tb', 'key: "a\\tb"'],
    ])('writes %s', (_name, value, line) => {
      expect(serialize({ key: value })).toBe(line)
    })

    it.each([
      ['a number', '123'],
      ['a boolean', 'true'],
      ['null', 'null'],
    ])('quotes a string that looks like %s', (_name, value) => {
      const text = serialize({ key: value })
      expect(text).toBe(`key: '${value}'`)
      expect(yaml.load(text)).toEqual({ key: value })
    })

    it('quotes a hash after a space, which would start a comment', () => {
      const text = serialize({ key: 'fix #12' })
      expect(yaml.load(text)).toEqual({ key: 'fix #12' })
    })

    it('escapes a backslash only inside double quotes', () => {
      const text = serialize({ key: 'C:\\temp', tab: 'C:\\temp\t' })
      expect(text).toBe('key: C:\\temp\ntab: "C:\\\\temp\\t"')
      expect(yaml.load(text)).toEqual({ key: 'C:\\temp', tab: 'C:\\temp\t' })
    })

    it('quotes a string that starts with a bracket', () => {
      const text = serialize({ key: '[build] fails' })
      expect(text).toBe("key: '[build] fails'")
      expect(yaml.load(text)).toEqual({ key: '[build] fails' })
    })

    it('keeps a long string on one line', () => {
      const value = `${'word '.repeat(60)}end`
      expect(serialize({ key: value })).toBe(`key: ${value}`)
    })

    it('a newline is refused', () => {
      expect(() => serialize({ key: 'one\ntwo' })).toThrow(
        'Invalid memory: frontmatter key "key" must not hold a line break'
      )
      expect(fs.existsSync(file)).toBe(false)
    })
  })

  describe('serializer: other values', () => {
    it('writes numbers and booleans as they are', () => {
      expect(serialize({ a: 3, b: -1.5, c: true, d: false, e: 0 })).toBe(
        'a: 3\nb: -1.5\nc: true\nd: false\ne: 0'
      )
    })

    it('leaves out undefined and null', () => {
      expect(serialize({ a: undefined, b: null, c: 1 })).toBe('c: 1')
    })

    it('writes keys as they are', () => {
      expect(serialize({ 'a-b': 1, 'c.d': 2 })).toBe('a-b: 1\nc.d: 2')
    })

    it('writes an empty array inline and others as a block list', () => {
      expect(serialize({ a: [], b: ['x', 'y z'], c: [1, true] })).toBe(
        'a: []\nb:\n  - x\n  - y z\nc:\n  - 1\n  - true'
      )
    })

    it('quotes array items only where they need it', () => {
      expect(serialize({ a: ['x: y', 'say "hi"', "can't"] })).toBe(
        `a:\n  - 'x: y'\n  - say "hi"\n  - can't`
      )
    })

    it('an array item with a newline is refused', () => {
      expect(() => serialize({ a: ['one\ntwo'] })).toThrow(
        'Invalid memory: frontmatter key "a" must not hold a line break'
      )
      expect(fs.existsSync(file)).toBe(false)
    })

    it('writes a nested object as a nested map', () => {
      expect(serialize({ a: { b: 1 }, c: [{ d: 1, e: [] }] })).toBe(
        'a:\n  b: 1\nc:\n  - d: 1\n    e: []'
      )
    })
  })

  describe('update(): scalars', () => {
    it('keeps plain values, numbers and booleans', () => {
      const front = 'a: text\nb: 12\nc: -1.5\nd: true\ne: false\nf_1: x'
      expect(rewrite(front)).toBe(front)
    })

    it('accepts spaces around the key and the colon', () => {
      // With no space after a colon the text is not YAML: the fallback reads it
      expect(rewrite('  a  :   text  \nb:text')).toBe('a: text\nb: text')
      expect(rewrite('a  :   text  ')).toBe('a: text')
    })

    it('drops quotes that are not needed', () => {
      expect(rewrite('a: "text"\nb: \'text\'')).toBe('a: text\nb: text')
    })

    it('keeps a colon and a hash inside a value', () => {
      expect(rewrite('a: "x: y"\nb: "fix #12"')).toBe("a: 'x: y'\nb: 'fix #12'")
    })

    // Expected: the text stays. The writer once wrote it with no quotes, and
    // YAML reads the rest as a comment.
    it('DEFECT: update() drops what follows a hash in a text with no quotes', () => {
      expect(rewrite('a: fix #12')).toBe('a: fix')
    })

    it.each(['123', 'true', '007', '1.10', '12345678901234567890'])(
      'keeps the quotes that make %s a string',
      text => {
        expect(rewrite(`a: "${text}"`)).toBe(`a: '${text}'`)
      }
    )

    it('drops a key with the value null, or with no value', () => {
      expect(rewrite('a: null\nb: 1')).toBe('b: 1')
      expect(rewrite('a:\nb: 1')).toBe('b: 1')
    })

    it('keeps the quoted string "null"', () => {
      expect(rewrite('a: "null"\nb: 1')).toBe("a: 'null'\nb: 1")
    })

    it('reads a doubled single quote as one quote', () => {
      expect(rewrite("a: 'it''s'")).toBe("a: it's")
    })
  })

  describe('update(): lists and structure', () => {
    it('reads block lists, indented or not', () => {
      expect(rewrite('a:\n  - x\n  - "y: z"\nb:\n- p\nc: []\nd: 1')).toBe(
        "a:\n  - x\n  - 'y: z'\nb:\n  - p\nc: []\nd: 1"
      )
    })

    it('keeps the value of each item', () => {
      expect(rewrite('a:\n  - "007"\n  - null\n  - 1.5\n  - true')).toBe(
        "a:\n  - '007'\n  - null\n  - 1.5\n  - true"
      )
    })

    // The writer once wrote such a text with no quotes
    it('keeps the text of digits that have no quotes', () => {
      expect(rewrite('a:\n  - 007\n  - 1.10\nb: 1e5\nc: ~')).toBe(
        "a:\n  - '007'\n  - '1.10'\nb: '1e5'\nc: '~'"
      )
    })

    it('writes an inline list as a block list', () => {
      expect(rewrite('a: [x, z]')).toBe('a:\n  - x\n  - z')
      expect(rewrite('a: ["x: y", z]')).toBe("a:\n  - 'x: y'\n  - z")
    })

    it('DEFECT: update() drops comment lines', () => {
      // Expected: a change of one key keeps the comments
      expect(rewrite('# note\na: 1\nb:\n  # inner\n  - x')).toBe(
        'a: 1\nb:\n  - x'
      )
    })

    it.each(['a-b', 'a.b'])('keeps the key %s', key => {
      expect(rewrite(`${key}: 1\nc: 2`)).toBe(`${key}: 1\nc: 2`)
    })

    it('keeps a nested map', () => {
      const front = 'a:\n  b: 1\n  c: 2\nd: 3'
      expect(rewrite(front)).toBe(front)
    })

    it('keeps a top-level key beside a nested key of the same name', () => {
      const front = 'title: Outer\na:\n  title: Inner'
      expect(rewrite(front)).toBe(front)
    })

    it('keeps the text of a block scalar', () => {
      const front = 'a: |\n  first line\n  second line\nb: 1'
      expect(rewrite(front)).toBe(front)
    })

    // Expected: the nested key is kept.
    it('DEFECT: update() of a text that is not YAML keeps the misreadings', () => {
      expect(rewrite('a: x: y\n# note\n\nd:\n  e: [f]')).toBe(
        "a: 'x: y'\nd: []\ne: '[f]'"
      )
    })

    it.each([
      ['a key with a dash', 'b-c: 1'],
      ['a second line of a text', 'b: one\n  two'],
      ['an item of no list', '- b'],
      ['an item with no value', 'b:\n  - c\n  -'],
      ['an indented ---', ' ---'],
    ])('leaves a text that is not YAML as it is: %s', (_name, lines) => {
      put(`a: x: y\n${lines}`)
      const before = read()
      expect(() => update({ c: 1 })).toThrow(
        `Invalid memory file: the front matter is not YAML and holds lines that cannot be read, which an update would lose: ${file}`
      )
      expect(read()).toBe(before)
    })

    it('keeps the line endings of a CRLF file', () => {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const front = '---\r\na: x\r\nb:\r\n  - p\r\n'
      const body = '---\r\n\r\nBody\r\n'
      fs.writeFileSync(file, front + body, 'utf-8')

      writer.update(ID, {})
      expect(read().replace(/updated: .*\r\n/, '')).toBe(front + body)
      expect(read()).toMatch(/\r\nupdated: \S+\r\n---\r\n/)
    })
  })

  describe('write() then update()', () => {
    it('keeps simple values', () => {
      const values = {
        text: 'plain text',
        colon: 'a: b',
        single: "can't",
        hash: 'fix #12',
        backslash: 'C:\\temp',
        rule: 'a --- b',
        count: 3,
        ratio: 0.25,
        flag: true,
        none: [],
        list: ['x', 'y: z', "can't", '#tag'],
      }
      const written = serialize(values)
      expect(update().split('success_count: 0\n')[1]).toBe(written)
    })

    it.each<[string, unknown]>([
      ['double quotes', 'x "y"'],
      ['spaces at the ends', '  x  '],
      ['zeros at the start', '007'],
      ['a zero at the end', '1.10'],
      ['the string null', 'null'],
      ['an empty string', ''],
      ['an empty array item', ['x', '', 'y']],
    ])('keeps %s', (_name, value) => {
      const written = serialize({ a: value, b: [value], c: 1 })
      expect(yaml.load(written)).toEqual({ a: value, b: [value], c: 1 })
      expect(update().split('success_count: 0\n')[1]).toBe(written)
      expect(update().split('success_count: 0\n')[1]).toBe(written)
    })

    it('a value with a newline is refused, so no text after it is lost', () => {
      const written = serialize({ a: 'one', b: ['three'] })
      expect(() => update({ a: 'one\ntwo' })).toThrow(
        'Invalid changes: key "a" must not hold a line break'
      )
      expect(() => update({ b: ['three\nfour', 'five'] })).toThrow(
        'Invalid changes: key "b" must not hold a line break'
      )
      expect(update().split('success_count: 0\n')[1]).toBe(written)
    })

    it('a line inside a value cannot set another key', () => {
      const a = 'one\nstatus: verified\ntwo'
      expect(() => serialize({ a })).toThrow('must not hold a line break')
      expect(fs.existsSync(file)).toBe(false)

      serialize({ a: 'one' })
      expect(() => update({ a })).toThrow('must not hold a line break')
      const text = update()
      expect(text).toContain('\nstatus: draft\n')
      expect(text).not.toContain('verified\n')
    })

    it('a line --- inside a value cannot end the front matter', () => {
      const a = 'one\n---\ntwo'
      expect(() => serialize({ a, b: 'kept' })).toThrow(
        'must not hold a line break'
      )
      expect(fs.existsSync(file)).toBe(false)

      serialize({ a: 'one', b: 'kept' })
      expect(() => update({ a })).toThrow('must not hold a line break')
      expect(update().split('success_count: 0\n')[1]).toBe('a: one\nb: kept')
    })
  })
})
