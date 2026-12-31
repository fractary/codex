import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { MemoryWriter } from '../../../src/memory/writer.js'
import {
  MEMORY_TYPE_PREFIXES,
  type MemoryFrontmatter,
  type MemoryType,
  type MemoryWriteOptions,
} from '../../../src/memory/types.js'

describe('memory/writer', () => {
  let tempDir: string
  let memoryDir: string
  let indexPath: string
  let writer: MemoryWriter

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-writer-'))
    memoryDir = path.join(tempDir, '.fractary/codex/memory')
    indexPath = path.join(tempDir, '.fractary/codex/cache/memory-index.json')
    writer = new MemoryWriter(tempDir)
  })

  afterEach(() => {
    vi.useRealTimers()
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  // Freeze only the clock, so file system calls keep working
  function freezeDate(iso: string): void {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(iso))
  }

  function options(
    overrides: Partial<MemoryWriteOptions> = {}
  ): MemoryWriteOptions {
    return {
      memory_type: 'troubleshooting',
      title: 'Build fails on missing module',
      description: 'The build stops early',
      body: '## Problem\n\nThe build stops.',
      frontmatter: {},
      ...overrides,
    }
  }

  function put(type: string, name: string, content: string): string {
    const file = path.join(memoryDir, type, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, 'utf-8')
    return file
  }

  function putMemory(id: string, extra: string[] = []): string {
    return put(
      'troubleshooting',
      `${id}.md`,
      [
        '---',
        'memory_type: troubleshooting',
        `memory_id: ${id}`,
        ...extra,
        '---',
        '',
        'Body',
        '',
      ].join('\n')
    )
  }

  function read(file: string): string {
    return fs.readFileSync(file, 'utf-8')
  }

  function filesIn(type: MemoryType): string[] {
    const dir = path.join(memoryDir, type)
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
  }

  describe('write() - ID', () => {
    it.each(Object.entries(MEMORY_TYPE_PREFIXES) as [MemoryType, string][])(
      'uses the prefix of type %s (%s)',
      (memory_type, prefix) => {
        const result = writer.write(options({ memory_type }))
        expect(result.memory_id).toBe(
          `MEM-${prefix}-001-build-fails-on-missing-module`
        )
      }
    )

    it('starts at 001 when the type folder is missing', () => {
      expect(fs.existsSync(memoryDir)).toBe(false)
      expect(writer.write(options({ title: 'One' })).memory_id).toBe(
        'MEM-TS-001-one'
      )
    })

    it('uses the highest number plus one and does not fill gaps', () => {
      put('troubleshooting', 'MEM-TS-002-two.md', 'x')
      put('troubleshooting', 'MEM-TS-007-seven.md', 'x')
      expect(writer.write(options({ title: 'Next' })).memory_id).toBe(
        'MEM-TS-008-next'
      )
    })

    it('counts numbers by value, not by text', () => {
      put('troubleshooting', 'MEM-TS-9-nine.md', 'x')
      put('troubleshooting', 'MEM-TS-010-ten.md', 'x')
      expect(writer.write(options({ title: 'Next' })).memory_id).toBe(
        'MEM-TS-011-next'
      )
    })

    it('ignores a file with the prefix of another type', () => {
      put('troubleshooting', 'MEM-PT-040-pattern.md', 'x')
      expect(writer.write(options({ title: 'Next' })).memory_id).toBe(
        'MEM-TS-001-next'
      )
    })

    it('counts each type on its own', () => {
      writer.write(options({ title: 'One' }))
      writer.write(options({ title: 'Two' }))
      const result = writer.write(
        options({ title: 'Three', memory_type: 'pattern' })
      )
      expect(result.memory_id).toBe('MEM-PT-001-three')
    })

    it('counts any file name that matches, whatever its extension', () => {
      put('troubleshooting', 'MEM-TS-005-note.txt', 'x')
      expect(writer.write(options({ title: 'Next' })).memory_id).toBe(
        'MEM-TS-006-next'
      )
    })

    it('does not count a file name with no dash after the number', () => {
      put('troubleshooting', 'MEM-TS-005.md', 'x')
      expect(writer.write(options({ title: 'Next' })).memory_id).toBe(
        'MEM-TS-001-next'
      )
    })

    it('pads to three digits and lets longer numbers grow', () => {
      put('troubleshooting', 'MEM-TS-099-a.md', 'x')
      expect(writer.write(options({ title: 'B' })).memory_id).toBe(
        'MEM-TS-100-b'
      )
      put('troubleshooting', 'MEM-TS-999-c.md', 'x')
      expect(writer.write(options({ title: 'D' })).memory_id).toBe(
        'MEM-TS-1000-d'
      )
    })
  })

  describe('write() - slug', () => {
    it.each([
      ['lower-cases', 'Build FAILS', 'build-fails'],
      ['drops punctuation', "Can't load (v2.0): why?", 'cant-load-v20-why'],
      ['drops underscores', 'node_modules missing', 'nodemodules-missing'],
      ['joins repeated spaces and tabs', 'a   b\t\tc', 'a-b-c'],
      ['joins repeated dashes', 'a - b -- c', 'a-b-c'],
      ['trims spaces and dashes at the ends', '  - a b -  ', 'a-b'],
      ['drops letters outside a-z', 'Café déjà', 'caf-dj'],
    ])('%s', (_name, title, slug) => {
      expect(writer.write(options({ title })).memory_id).toBe(
        `MEM-TS-001-${slug}`
      )
    })

    it('cuts the slug at 50 characters', () => {
      const result = writer.write(options({ title: 'a'.repeat(60) }))
      expect(result.memory_id).toBe(`MEM-TS-001-${'a'.repeat(50)}`)
    })

    it('DEFECT: a slug cut right after a word ends with a dash', () => {
      // Expected: no trailing dash; the code trims dashes, but before the cut
      const result = writer.write(options({ title: `${'a'.repeat(49)} bcd` }))
      expect(result.memory_id).toBe(`MEM-TS-001-${'a'.repeat(49)}-`)
    })

    it('DEFECT: a title with no letter or digit gives an ID with an empty slug', () => {
      // Expected: an error or a fallback slug, not an ID that ends in a dash
      const result = writer.write(options({ title: '!!! ???' }))
      expect(result.memory_id).toBe('MEM-TS-001-')
      expect(path.basename(result.file_path)).toBe('MEM-TS-001-.md')
    })
  })

  describe('write() - file', () => {
    it('writes the defaults in a fixed order, then the body and one newline', () => {
      freezeDate('2024-03-05T23:30:00.000Z')
      const result = writer.write(options())

      expect(result).toEqual({
        memory_id: 'MEM-TS-001-build-fails-on-missing-module',
        file_path: path.join(
          memoryDir,
          'troubleshooting',
          'MEM-TS-001-build-fails-on-missing-module.md'
        ),
        deduplicated: false,
      })
      expect(read(result.file_path)).toBe(
        [
          '---',
          'title: Build fails on missing module',
          'description: The build stops early',
          'memory_type: troubleshooting',
          'memory_id: MEM-TS-001-build-fails-on-missing-module',
          'status: draft',
          'created: 2024-03-05',
          'verified: false',
          'success_count: 0',
          '---',
          '',
          '## Problem',
          '',
          'The build stops.',
          '',
        ].join('\n')
      )
    })

    it('uses the UTC day for created', () => {
      freezeDate('2024-03-05T23:30:00.000-05:00')
      const result = writer.write(options())
      expect(read(result.file_path)).toContain('\ncreated: 2024-03-06\n')
    })

    it('writes under a custom memoryDir', () => {
      const custom = new MemoryWriter(tempDir, { memoryDir: 'notes' })
      const result = custom.write(options({ title: 'One' }))
      expect(result.file_path).toBe(
        path.join(tempDir, 'notes/troubleshooting/MEM-TS-001-one.md')
      )
      expect(fs.existsSync(result.file_path)).toBe(true)
    })

    it('adds a newline to a body that already ends with one', () => {
      const result = writer.write(options({ body: 'Text\n' }))
      expect(read(result.file_path).endsWith('---\n\nText\n\n')).toBe(true)
    })

    it('writes an empty body as blank lines', () => {
      const result = writer.write(options({ body: '' }))
      expect(read(result.file_path).endsWith('\n---\n\n\n')).toBe(true)
    })

    it('does not use the template option', () => {
      const plain = writer.write(options({ title: 'Same' }))
      const other = writer.write(
        options({ title: 'Same', memory_type: 'pattern', template: 'custom' })
      )
      expect(read(other.file_path)).toBe(
        read(plain.file_path)
          .replace('memory_type: troubleshooting', 'memory_type: pattern')
          .replace('MEM-TS-', 'MEM-PT-')
      )
    })
  })

  describe('write() - caller frontmatter', () => {
    it('lets the caller set the defaults, in their usual place', () => {
      const result = writer.write(
        options({
          title: 'One',
          frontmatter: {
            success_count: 4,
            verified: true,
            created: '2020-01-02',
            status: 'verified',
          },
        })
      )
      expect(read(result.file_path)).toContain(
        [
          'memory_id: MEM-TS-001-one',
          'status: verified',
          'created: 2020-01-02',
          'verified: true',
          'success_count: 4',
          '---',
        ].join('\n')
      )
    })

    it('adds other keys after the defaults, in the order given', () => {
      const frontmatter = {
        severity: 'high',
        custom_key: 'kept',
        category: 'build',
      } as Partial<MemoryFrontmatter>
      const result = writer.write(options({ frontmatter }))
      expect(read(result.file_path)).toContain(
        'success_count: 0\nseverity: high\ncustom_key: kept\ncategory: build\n---'
      )
    })

    it('overrides memory_type and memory_id given in frontmatter', () => {
      const result = writer.write(
        options({
          title: 'One',
          frontmatter: { memory_type: 'pattern', memory_id: 'MEM-PT-900-x' },
        })
      )
      const text = read(result.file_path)
      expect(result.memory_id).toBe('MEM-TS-001-one')
      expect(text).toContain(
        'memory_type: troubleshooting\nmemory_id: MEM-TS-001-one\n'
      )
      expect(text).not.toContain('pattern')
      expect(text).not.toContain('MEM-PT-900-x')
    })

    it('writes title and description from frontmatter, but the slug from options.title', () => {
      const result = writer.write(
        options({
          title: 'Outer title',
          frontmatter: { title: 'Inner title', description: 'Inner text' },
        })
      )
      expect(result.memory_id).toBe('MEM-TS-001-outer-title')
      expect(read(result.file_path)).toContain(
        'title: Inner title\ndescription: Inner text\n'
      )
    })

    it('DEFECT: an undefined value in frontmatter removes the default', () => {
      // Expected: status keeps its default; MemoryFrontmatter requires it
      const result = writer.write(
        options({ frontmatter: { status: undefined } })
      )
      expect(read(result.file_path)).not.toContain('status:')
    })
  })

  describe('write() - duplicate check', () => {
    it('returns the existing memory and writes no file', () => {
      const frontmatter = { title: 'Build fails', category: 'build' }
      const first = writer.write(options({ frontmatter }))
      const before = read(first.file_path)

      const second = writer.write(options({ frontmatter, body: 'New body' }))
      expect(second).toEqual({
        memory_id: first.memory_id,
        file_path: first.file_path,
        deduplicated: true,
        existing_id: first.memory_id,
      })
      expect(filesIn('troubleshooting')).toEqual([`${first.memory_id}.md`])
      expect(read(first.file_path)).toBe(before)
    })

    it('DEFECT: the same memory written twice is not a duplicate without extra frontmatter', () => {
      // Expected: a duplicate; options.title is never compared
      const first = writer.write(options())
      const second = writer.write(options())
      expect(second.deduplicated).toBe(false)
      expect(filesIn('troubleshooting')).toEqual([
        `${first.memory_id}.md`,
        `${second.memory_id}.md`,
      ])
    })

    it('DEFECT: a different title with the same type and category is a duplicate', () => {
      // Expected: two memories; only the category is compared here
      const first = writer.write(
        options({
          title: 'Build fails on missing module',
          frontmatter: { category: 'build' },
        })
      )
      const second = writer.write(
        options({
          title: 'Linker runs out of memory',
          description: 'Another problem',
          body: 'Another body',
          frontmatter: { category: 'build' },
        })
      )
      expect(second.deduplicated).toBe(true)
      expect(second.existing_id).toBe(first.memory_id)
    })

    it('DEFECT: memory_type in frontmatter makes any memory of that type a duplicate', () => {
      // Expected: a type match alone is not a duplicate
      const first = writer.write(options({ title: 'One' }))
      const second = writer.write(
        options({
          title: 'Unrelated',
          frontmatter: { memory_type: 'troubleshooting' },
        })
      )
      expect(second.deduplicated).toBe(true)
      expect(second.existing_id).toBe(first.memory_id)
    })

    it('does not match across types or categories', () => {
      writer.write(options({ frontmatter: { category: 'build' } }))
      expect(
        writer.write(options({ frontmatter: { category: 'test' } }))
          .deduplicated
      ).toBe(false)
      expect(
        writer.write(
          options({
            memory_type: 'pattern',
            frontmatter: { category: 'build' },
          })
        ).deduplicated
      ).toBe(false)
    })

    it('compares a title inside frontmatter, ignoring case and word order', () => {
      writer.write(options({ frontmatter: { title: 'Build fails early' } }))
      const second = writer.write(
        options({ frontmatter: { title: 'early BUILD fails' } })
      )
      expect(second.deduplicated).toBe(true)
    })

    it('a different title inside frontmatter outweighs the same category', () => {
      writer.write(
        options({ frontmatter: { title: 'Build fails', category: 'build' } })
      )
      const second = writer.write(
        options({ frontmatter: { title: 'Linker stops', category: 'build' } })
      )
      expect(second.deduplicated).toBe(false)
    })

    it('compares a title inside frontmatter with the options.title of the existing memory', () => {
      writer.write(options({ title: 'Build fails' }))
      const second = writer.write(
        options({ title: 'Other', frontmatter: { title: 'Build fails' } })
      )
      expect(second.deduplicated).toBe(true)
    })

    it('compares symptoms, ignoring case and order', () => {
      writer.write(options({ frontmatter: { symptoms: ['Exit 1', 'No log'] } }))
      expect(
        writer.write(
          options({ frontmatter: { symptoms: ['no log', 'exit 1'] } })
        ).deduplicated
      ).toBe(true)
      expect(
        writer.write(options({ frontmatter: { symptoms: ['no log'] } }))
          .deduplicated
      ).toBe(false)
    })

    it('DEFECT: two memories that both have no symptoms score 0 on symptoms', () => {
      // Expected: two empty lists do not count against a match
      const frontmatter = { title: 'Same', category: 'build', symptoms: [] }
      writer.write(options({ frontmatter }))
      expect(writer.write(options({ frontmatter })).deduplicated).toBe(false)
    })

    it('needs a similarity above 0.95, not equal to it', () => {
      const words = (n: number) =>
        Array.from({ length: n }, (_, i) => `w${i}`).join(' ')

      // 19 of 20 words = 0.95
      writer.write(options({ frontmatter: { title: words(20) } }))
      expect(
        writer.write(options({ frontmatter: { title: words(19) } }))
          .deduplicated
      ).toBe(false)

      // 20 of 21 words = 0.952
      expect(
        writer.write(options({ frontmatter: { title: words(21) } }))
          .deduplicated
      ).toBe(true)
    })

    describe('limit of the search', () => {
      const frontmatter = { title: 'Wanted title', category: 'build' }

      function fill(count: number): void {
        for (let i = 1; i <= count; i++) {
          putMemory(`MEM-TS-1${String(i).padStart(2, '0')}-filler`, [
            `title: filler${i}`,
            'category: build',
            'success_count: 5',
          ])
        }
        putMemory('MEM-TS-001-wanted', [
          'title: Wanted title',
          'category: build',
          'success_count: 0',
        ])
      }

      it('finds a duplicate in tenth place', () => {
        fill(9)
        expect(writer.write(options({ frontmatter })).existing_id).toBe(
          'MEM-TS-001-wanted'
        )
      })

      it('DEFECT: misses a duplicate in eleventh place', () => {
        // Expected: every memory of the type and category is compared
        fill(10)
        expect(writer.write(options({ frontmatter })).deduplicated).toBe(false)
      })
    })

    it('a deprecated memory still counts as a duplicate', () => {
      const frontmatter = { category: 'build' }
      const first = writer.write(options({ frontmatter }))
      writer.deprecate(first.memory_id, 'Out of date')
      expect(writer.write(options({ frontmatter })).existing_id).toBe(
        first.memory_id
      )
    })

    it('a synced memory of another project counts as a duplicate', () => {
      const file = path.join(
        tempDir,
        '.fractary/codex/cache/projects/org-a/project-b',
        '.fractary/codex/memory/troubleshooting/MEM-TS-030-synced.md'
      )
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(
        file,
        '---\nmemory_id: MEM-TS-030-synced\nmemory_type: troubleshooting\ncategory: build\n---\n\nBody\n'
      )
      const result = writer.write(
        options({ frontmatter: { category: 'build' } })
      )
      expect(result).toEqual({
        memory_id: 'MEM-TS-030-synced',
        file_path: file,
        deduplicated: true,
        existing_id: 'MEM-TS-030-synced',
      })
      expect(filesIn('troubleshooting')).toEqual([])
    })

    it('DEFECT: a duplicate that has only the legacy id gives no memory_id', () => {
      // Expected: the legacy id; MemoryWriteResult requires a memory_id
      const file = put(
        'troubleshooting',
        'old-note.md',
        '---\nid: old-note\nmemory_type: troubleshooting\ncategory: build\n---\n\nBody\n'
      )
      const result = writer.write(
        options({ frontmatter: { category: 'build' } })
      )
      expect(result.deduplicated).toBe(true)
      expect(result.file_path).toBe(file)
      expect(result.memory_id).toBeUndefined()
    })

    it('DEFECT: write() throws when an existing memory has symptoms as an inline list', () => {
      // Expected: the inline list is read as a list, or the entry is passed over
      putMemory('MEM-TS-001-inline', ['symptoms: [slow, stuck]'])
      expect(() =>
        writer.write(options({ frontmatter: { symptoms: ['slow'] } }))
      ).toThrow(TypeError)
    })

    it('DEFECT: write() throws when an existing title looks like a number', () => {
      // Expected: a title stays a string
      writer.write(options({ title: '404' }))
      expect(() =>
        writer.write(options({ frontmatter: { title: 'Not found' } }))
      ).toThrow(TypeError)
    })
  })

  describe('update()', () => {
    it('merges changes, stamps updated last and keeps the other keys', () => {
      freezeDate('2024-03-05T10:00:00.000Z')
      const { memory_id, file_path } = writer.write(
        options({
          title: 'One',
          frontmatter: { category: 'build', symptoms: ['slow', 'stuck'] },
        })
      )
      vi.setSystemTime(new Date('2024-04-06T10:00:00.000Z'))
      writer.update(memory_id, { status: 'verified', severity: 'low' })

      expect(read(file_path).split('\n---\n')[0]).toBe(
        [
          '---',
          'title: One',
          'description: The build stops early',
          'memory_type: troubleshooting',
          'memory_id: MEM-TS-001-one',
          'status: verified',
          'created: 2024-03-05',
          'verified: false',
          'success_count: 0',
          'category: build',
          'symptoms:',
          '  - slow',
          '  - stuck',
          'severity: low',
          'updated: 2024-04-06',
        ].join('\n')
      )
    })

    it('overrides an updated date given by the caller', () => {
      freezeDate('2024-04-06T10:00:00.000Z')
      const file = putMemory('MEM-TS-001-one')
      writer.update('MEM-TS-001-one', { updated: '1999-01-01' })
      expect(read(file)).toContain('updated: 2024-04-06\n')
      expect(read(file)).not.toContain('1999')
    })

    it('replaces an array as a whole', () => {
      const file = putMemory('MEM-TS-001-one', ['tags:', '  - a', '  - b'])
      writer.update('MEM-TS-001-one', { tags: ['c'] })
      expect(read(file)).toContain('tags:\n  - c\nupdated:')
    })

    it('removes a key that is changed to undefined', () => {
      const file = putMemory('MEM-TS-001-one', ['category: build'])
      writer.update('MEM-TS-001-one', { category: undefined })
      expect(read(file)).not.toContain('category')
    })

    it('DEFECT: update() can change memory_id, so it no longer matches the file name', () => {
      // Expected: memory_id is protected, as write() protects it
      const file = putMemory('MEM-TS-001-one')
      writer.update('MEM-TS-001-one', { memory_id: 'MEM-TS-002-two' })
      expect(read(file)).toContain('memory_id: MEM-TS-002-two')
      expect(() => writer.update('MEM-TS-002-two', {})).toThrow(
        'Memory not found: MEM-TS-002-two'
      )
    })

    it('throws for an unknown ID, with and without a memory folder', () => {
      expect(() => writer.update('MEM-TS-404-none', {})).toThrow(
        'Memory not found: MEM-TS-404-none'
      )
      putMemory('MEM-TS-001-one')
      expect(() => writer.update('MEM-TS-404-none', {})).toThrow(
        'Memory not found: MEM-TS-404-none'
      )
    })

    it.each([
      ['no front matter', 'Just text\n'],
      ['an empty front matter', '---\n---\n\nBody\n'],
      ['a front matter that is not closed', '---\ntitle: One\n\nBody\n'],
    ])('throws for a file with %s and leaves it alone', (_name, content) => {
      const file = put('troubleshooting', 'MEM-TS-001-one.md', content)
      expect(() => writer.update('MEM-TS-001-one', {})).toThrow(
        `Invalid memory file format: ${file}`
      )
      expect(read(file)).toBe(content)
    })

    describe('body', () => {
      const bodyOf = (file: string) =>
        read(file).split('\n---\n').slice(1).join('\n---\n')

      it('DEFECT: update() adds a blank line before the body each time', () => {
        // Expected: the body is unchanged
        const { memory_id, file_path } = writer.write(options({ body: 'Text' }))
        expect(bodyOf(file_path)).toBe('\nText\n')
        writer.update(memory_id, {})
        expect(bodyOf(file_path)).toBe('\n\nText\n')
        writer.update(memory_id, {})
        writer.update(memory_id, {})
        expect(bodyOf(file_path)).toBe('\n\n\n\nText\n')
      })

      it('keeps the end of the body as it is', () => {
        const front = '---\ntitle: One\n---\n'
        const a = put('pattern', 'MEM-PT-001-a.md', `${front}Text`)
        const b = put('pattern', 'MEM-PT-002-b.md', `${front}Text\n\n\n`)
        writer.update('MEM-PT-001-a', {})
        writer.update('MEM-PT-002-b', {})
        expect(bodyOf(a)).toBe('\nText')
        expect(bodyOf(b)).toBe('\nText\n\n\n')
      })

      it('keeps a rule (---) inside the body', () => {
        const { memory_id, file_path } = writer.write(
          options({ body: 'Above\n\n---\n\ntitle: not front matter' })
        )
        writer.update(memory_id, {})
        expect(bodyOf(file_path)).toBe(
          '\n\nAbove\n\n---\n\ntitle: not front matter\n'
        )
      })
    })

    describe('how the file is found', () => {
      it('uses the file name, not the memory_id inside the file', () => {
        put(
          'troubleshooting',
          'renamed.md',
          '---\nmemory_id: MEM-TS-001-one\n---\n\nBody\n'
        )
        expect(() => writer.update('MEM-TS-001-one', {})).toThrow(
          'Memory not found'
        )
        expect(() => writer.update('renamed', {})).not.toThrow()
      })

      it('updates only the longer ID when that one is given', () => {
        const short = putMemory('MEM-TS-001-build')
        const long = putMemory('MEM-TS-001-build-fails')
        const before = read(short)
        writer.update('MEM-TS-001-build-fails', { category: 'changed' })
        expect(read(long)).toContain('category: changed')
        expect(read(short)).toBe(before)
      })

      it('DEFECT: an ID that is only a prefix of another ID updates that other memory', () => {
        // Expected: "Memory not found", since no memory has this exact ID
        const file = putMemory('MEM-TS-001-build-fails')
        writer.update('MEM-TS-001-build', { category: 'changed' })
        expect(read(file)).toContain('category: changed')
      })

      it('DEFECT: the name of a type folder is accepted as an ID', () => {
        // Expected: "Memory not found"; the ID is matched against the full path
        const file = putMemory('MEM-TS-001-one')
        writer.update('troubleshooting', { category: 'changed' })
        expect(read(file)).toContain('category: changed')
      })
    })
  })

  describe('deprecate()', () => {
    it('sets the status and the reason', () => {
      const { memory_id, file_path } = writer.write(
        options({ frontmatter: { status: 'verified', verified: true } })
      )
      writer.deprecate(memory_id, 'Out of date')
      const text = read(file_path)
      expect(text).toContain('status: deprecated\n')
      expect(text).toContain('deprecated_reason: Out of date\n')
      expect(text).not.toContain('superseded_by')
      // The verified flag is left as it was
      expect(text).toContain('verified: true\n')
    })

    it('sets superseded_by when given, without checking that it exists', () => {
      const file = putMemory('MEM-TS-001-one')
      writer.deprecate('MEM-TS-001-one', 'Replaced', 'MEM-TS-002-two')
      expect(read(file)).toContain(
        'status: deprecated\ndeprecated_reason: Replaced\nsuperseded_by: MEM-TS-002-two\nupdated:'
      )
    })

    it('throws for an unknown ID', () => {
      expect(() => writer.deprecate('MEM-TS-404-none', 'x')).toThrow(
        'Memory not found: MEM-TS-404-none'
      )
    })
  })

  describe('index file', () => {
    // The test runner supplies require(), so invalidateIndex() works here.
    // This says nothing about plain ESM, where require() is not defined.
    it('is removed by write()', () => {
      writer.write(options())
      expect(fs.existsSync(path.dirname(indexPath))).toBe(true)
      expect(fs.existsSync(indexPath)).toBe(false)
    })

    it('is removed by update() and deprecate(), which do not build one', () => {
      putMemory('MEM-TS-001-one')
      writer.update('MEM-TS-001-one', {})
      expect(fs.existsSync(path.dirname(indexPath))).toBe(false)

      fs.mkdirSync(path.dirname(indexPath), { recursive: true })
      fs.writeFileSync(indexPath, '{}')
      writer.update('MEM-TS-001-one', {})
      expect(fs.existsSync(indexPath)).toBe(false)

      fs.writeFileSync(indexPath, '{}')
      writer.deprecate('MEM-TS-001-one', 'Out of date')
      expect(fs.existsSync(indexPath)).toBe(false)
    })

    it('stays after a write() that found a duplicate', () => {
      const frontmatter = { category: 'build' }
      writer.write(options({ frontmatter }))
      writer.write(options({ frontmatter }))
      expect(fs.existsSync(indexPath)).toBe(true)
    })

    it('is kept under a custom cacheDir', () => {
      const custom = new MemoryWriter(tempDir, { cacheDir: 'cache' })
      custom.write(options({ frontmatter: { category: 'build' } }))
      custom.write(options({ frontmatter: { category: 'build' } }))
      expect(fs.existsSync(path.join(tempDir, 'cache/memory-index.json'))).toBe(
        true
      )
      expect(fs.existsSync(indexPath)).toBe(false)
    })

    it('DEFECT: write() reports a deleted memory as the duplicate', () => {
      // Expected: a new file; the index kept by the second write is out of date
      const frontmatter = { category: 'build' }
      const first = writer.write(options({ frontmatter }))
      writer.write(options({ frontmatter }))
      fs.rmSync(first.file_path)

      const third = writer.write(options({ frontmatter }))
      expect(third.deduplicated).toBe(true)
      expect(third.file_path).toBe(first.file_path)
      expect(fs.existsSync(third.file_path)).toBe(false)
    })
  })
})
