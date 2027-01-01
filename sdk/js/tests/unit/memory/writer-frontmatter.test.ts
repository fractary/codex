import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import yaml from 'js-yaml'
import { MemoryWriter } from '../../../src/memory/writer.js'
import type { MemoryFrontmatter } from '../../../src/memory/types.js'

// The serializer and the parser of the writer are private. The serializer is
// reached by write(), the parser by update() on a file written by hand.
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

  // write() then update(), only the lines after the defaults
  function roundTrip(values: Record<string, unknown>): string {
    serialize(values)
    return update().split('success_count: 0\n')[1] ?? ''
  }

  describe('serializer: strings', () => {
    it.each([
      ['plain text', 'plain text', 'key: plain text'],
      ['a colon', 'a: b', 'key: "a: b"'],
      ['a colon with no space', 'a:b', 'key: "a:b"'],
      ['a double quote', 'say "hi"', 'key: "say \\"hi\\""'],
      ['a single quote', "can't", 'key: "can\'t"'],
      ['a hash', 'fix #12', 'key: fix #12'],
      ['a backslash', 'a\\b', 'key: a\\b'],
      ['spaces at the ends', '  a  ', 'key:   a  '],
      ['a dash rule inside a line', 'a --- b', 'key: a --- b'],
      ['an empty string', '', 'key: '],
    ])('writes %s', (_name, value, line) => {
      expect(serialize({ key: value })).toBe(line)
    })

    it.each([
      ['a number', '123'],
      ['a boolean', 'true'],
      ['null', 'null'],
    ])(
      'DEFECT: writes a string that looks like %s without quotes',
      (_name, value) => {
        // Expected: quotes, so that a reader gets a string back
        const text = serialize({ key: value })
        expect(text).toBe(`key: ${value}`)
        expect(yaml.load(text)).not.toEqual({ key: value })
      }
    )

    it('DEFECT: a hash after a space is not quoted and starts a YAML comment', () => {
      // Expected: a YAML reader gets the full text
      const text = serialize({ key: 'fix #12' })
      expect(yaml.load(text)).toEqual({ key: 'fix' })
    })

    it('DEFECT: a backslash is not escaped inside double quotes', () => {
      // Expected: a YAML reader gets C:\temp, not a tab
      const text = serialize({ key: 'C:\\temp' })
      expect(text).toBe('key: "C:\\temp"')
      expect(yaml.load(text)).toEqual({ key: 'C:\temp' })
    })

    it('DEFECT: a string that starts with a bracket is not quoted and is not valid YAML', () => {
      // Expected: quotes
      const text = serialize({ key: '[build] fails' })
      expect(text).toBe('key: [build] fails')
      expect(() => yaml.load(text)).toThrow()
    })

    it('a newline is refused, as it would be written as it is', () => {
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

    it('quotes array items with a colon or a quote', () => {
      expect(serialize({ a: ['x: y', 'say "hi"', "can't"] })).toBe(
        'a:\n  - "x: y"\n  - "say \\"hi\\""\n  - "can\'t"'
      )
    })

    it('an array item with a newline is refused', () => {
      expect(() => serialize({ a: ['one\ntwo'] })).toThrow(
        'Invalid memory: frontmatter key "a" must not hold a line break'
      )
      expect(fs.existsSync(file)).toBe(false)
    })

    it('DEFECT: a nested object is written as [object Object]', () => {
      // Expected: a nested map or an error, not a silent loss
      expect(serialize({ a: { b: 1 }, c: [{ d: 1 }] })).toBe(
        'a: [object Object]\nc:\n  - [object Object]'
      )
    })
  })

  describe('parser in update(): scalars', () => {
    it('keeps plain values, numbers and booleans', () => {
      const front = 'a: text\nb: 12\nc: -1.5\nd: true\ne: false\nf_1: x'
      expect(rewrite(front)).toBe(front)
    })

    it('accepts spaces around the key and the colon', () => {
      expect(rewrite('  a  :   text  \nb:text')).toBe('a: text\nb: text')
    })

    it('drops quotes that are not needed', () => {
      expect(rewrite('a: "text"\nb: \'text\'')).toBe('a: text\nb: text')
    })

    it('keeps a colon and a hash inside a value', () => {
      expect(rewrite('a: "x: y"\nb: fix #12')).toBe('a: "x: y"\nb: fix #12')
    })

    it.each([
      ['"123"', '123'],
      ['"true"', 'true'],
    ])(
      'DEFECT: the quoted string %s comes back without quotes',
      (quoted, bare) => {
        // Expected: the quotes stay, since they make the value a string
        expect(rewrite(`a: ${quoted}`)).toBe(`a: ${bare}`)
      }
    )

    it.each([
      ['leading zeros', '"007"', '7'],
      ['a trailing zero', '"1.10"', '1.1'],
      ['many digits', '"12345678901234567890"', '12345678901234567000'],
    ])(
      'DEFECT: a quoted string with %s is changed as a number',
      (_name, quoted, changed) => {
        // Expected: the text of a quoted string is unchanged
        expect(rewrite(`a: ${quoted}`)).toBe(`a: ${changed}`)
      }
    )

    it('drops a key with the value null', () => {
      expect(rewrite('a: null\nb: 1')).toBe('b: 1')
    })

    it('DEFECT: a key with the quoted string "null" is dropped', () => {
      // Expected: the string null is kept
      expect(rewrite('a: "null"\nb: 1')).toBe('b: 1')
    })

    it('DEFECT: a key with an empty value becomes an empty array', () => {
      // Expected: an empty value stays empty
      expect(rewrite('a:\nb: 1')).toBe('a: []\nb: 1')
    })

    it('DEFECT: a doubled single quote is not read as one quote', () => {
      // Expected: "it's", which is what the YAML text means
      expect(rewrite("a: 'it''s'")).toBe('a: "it\'\'s"')
    })
  })

  describe('parser in update(): lists and structure', () => {
    it('reads block lists, indented or not', () => {
      expect(rewrite('a:\n  - x\n  - "y: z"\nb:\n- p\nc: []\nd: 1')).toBe(
        'a:\n  - x\n  - "y: z"\nb:\n  - p\nc: []\nd: 1'
      )
    })

    it('keeps items that look like numbers or null as text', () => {
      const front = 'a:\n  - 007\n  - null\n  - 1.10'
      expect(rewrite(front)).toBe(front)
    })

    it('keeps the text of a plain inline list', () => {
      expect(rewrite('a: [x, y]')).toBe('a: [x, y]')
    })

    it('DEFECT: an inline list with quotes turns into a string', () => {
      // Expected: still a list for a YAML reader
      const front = 'a: ["x: y", z]'
      expect(yaml.load(front)).toEqual({ a: ['x: y', 'z'] })
      const text = rewrite(front)
      expect(text).toBe('a: "[\\"x: y\\", z]"')
      expect(yaml.load(text)).toEqual({ a: '["x: y", z]' })
    })

    it('DEFECT: update() drops comment lines', () => {
      // Expected: a change of one key keeps the comments
      expect(rewrite('# note\na: 1\nb:\n  # inner\n  - x')).toBe(
        'a: 1\nb:\n  - x'
      )
    })

    it.each(['a-b', 'a.b'])('DEFECT: update() drops the key %s', key => {
      // Expected: unknown keys are kept; write() can write this key
      expect(rewrite(`${key}: 1\nc: 2`)).toBe('c: 2')
    })

    it('DEFECT: update() flattens a nested map', () => {
      // Expected: b and c stay under a
      expect(rewrite('a:\n  b: 1\n  c: 2\nd: 3')).toBe(
        'a: []\nb: 1\nc: 2\nd: 3'
      )
    })

    it('DEFECT: a nested key overwrites a top-level key of the same name', () => {
      // Expected: the top-level title is kept
      expect(rewrite('title: Outer\na:\n  title: Inner')).toBe(
        'title: Inner\na: []'
      )
    })

    it('DEFECT: update() loses the text of a block scalar', () => {
      // Expected: the text is kept
      expect(rewrite('a: |\n  first line\n  second line\nb: 1')).toBe(
        'a: |\nb: 1'
      )
    })

    it('DEFECT: update() on a CRLF file leaves mixed line endings', () => {
      // Expected: one kind of line ending through the file
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(
        file,
        '---\r\na: x\r\nb:\r\n  - y\r\n---\r\n\r\nBody\r\n',
        'utf-8'
      )
      expect(update()).toBe('a: x\nb:\n  - y')
      expect(read().endsWith('\n---\n\n\r\nBody\r\n')).toBe(true)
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

    it('DEFECT: each update() adds a backslash before a double quote', () => {
      // Expected: the value is the same after any number of updates
      expect(serialize({ a: 'x "y"', b: ['x "y"'] })).toBe(
        'a: "x \\"y\\""\nb:\n  - "x \\"y\\""'
      )
      expect(update().split('success_count: 0\n')[1]).toBe(
        'a: "x \\\\"y\\\\""\nb:\n  - "x \\\\"y\\\\""'
      )
      expect(update().split('success_count: 0\n')[1]).toBe(
        'a: "x \\\\\\"y\\\\\\""\nb:\n  - "x \\\\\\"y\\\\\\""'
      )
    })

    it('DEFECT: spaces at the ends of a value are lost', () => {
      // Expected: the value is unchanged
      expect(roundTrip({ a: '  x  ', b: ['  y  '] })).toBe('a: x\nb:\n  - y')
    })

    it('DEFECT: strings with zeros at the ends are changed', () => {
      // Expected: the strings are unchanged
      expect(roundTrip({ a: '007', b: '1.10' })).toBe('a: 7\nb: 1.1')
    })

    it('DEFECT: the string null is lost', () => {
      // Expected: the string is kept
      expect(roundTrip({ a: 'null', b: 1 })).toBe('b: 1')
    })

    it('DEFECT: an empty string becomes an empty array', () => {
      // Expected: an empty string
      expect(roundTrip({ a: '', b: 1 })).toBe('a: []\nb: 1')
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

    it('DEFECT: an empty array item is lost, with every item after it', () => {
      // Expected: all three items
      expect(roundTrip({ a: ['x', '', 'y'], b: 1 })).toBe('a:\n  - x\nb: 1')
    })
  })
})
