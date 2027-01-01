import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MemoryCommitReader } from '../../../src/memory/commit-reader.js'
import { parseFrontmatter } from '../../../src/memory/frontmatter.js'
import { MemorySearcher } from '../../../src/memory/searcher.js'
import { MemoryWriter } from '../../../src/memory/writer.js'
import type {
  MemoryProposalOptions,
  MemoryProposalOrigin,
  MemoryWriteOptions,
} from '../../../src/memory/types.js'

const MEMORY_DIR = '.fractary/codex/memory'
const INDEX_FILE = '.fractary/codex/cache/memory-index.json'

const TITLE = 'Build fails on missing module'
const SLUG = 'build-fails-on-missing-module'
const ORIGIN: MemoryProposalOrigin = {
  writer: 'run-writer',
  run_id: 'run-2f9c',
  step_id: 'build:test',
}

// With this run the ten characters of the hash are all digits
const DIGITS_ORIGIN: MemoryProposalOrigin = { ...ORIGIN, run_id: 'run-n84' }
const DIGITS_ID = `MEM-TS-h9039321901-${SLUG}`

// Settings on each call, so the machine's own configuration has no effect.
const GIT_SETTINGS = [
  'user.name=Test',
  'user.email=test@example.com',
  'commit.gpgsign=false',
  'core.autocrlf=false',
  'init.defaultBranch=main',
].flatMap(setting => ['-c', setting])

describe('memory/writer proposal IDs', () => {
  let roots: string[]
  let root: string
  let writer: MemoryWriter

  function newRoot(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-ids-'))
    roots.push(dir)
    return dir
  }

  beforeEach(() => {
    roots = []
    root = newRoot()
    writer = new MemoryWriter(root)
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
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
      title: TITLE,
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

  // The ID in a project of its own, where nothing else has been written
  function freshId(options: MemoryWriteOptions): string {
    const result = new MemoryWriter(newRoot()).write(options)
    expect(result.deduplicated).toBe(false)
    return result.memory_id
  }

  function expectedHash(options: MemoryWriteOptions): string {
    const { writer: name, run_id, step_id } = options.proposal!.origin
    const values = [options.memory_type, options.title, name, run_id, step_id]
    return createHash('sha256')
      .update(Buffer.from(JSON.stringify(values), 'utf-8'))
      .digest('hex')
      .slice(0, 10)
  }

  function typeDir(base = path.join(root, MEMORY_DIR)): string {
    return path.join(base, 'troubleshooting')
  }

  function memoryIdIn(file: string): string | undefined {
    return parseFrontmatter(fs.readFileSync(file, 'utf-8'))?.memory_id
  }

  describe('form', () => {
    it.each([
      ['troubleshooting', 'TS'],
      ['architectural-decision', 'AD'],
      ['performance', 'PF'],
      ['pattern', 'PT'],
      ['integration', 'IN'],
      ['convention', 'CV'],
    ])('should hold a hash for the type %s', (memory_type, prefix) => {
      const options = proposal({ memory_type })
      const { memory_id, file_path } = writer.write(options)
      expect(memory_id).toMatch(
        new RegExp(`^MEM-${prefix}-h[0-9a-f]{10}-${SLUG}$`)
      )
      expect(memory_id).toContain(`-h${expectedHash(options)}-`)
      expect(file_path).toBe(
        path.join(root, MEMORY_DIR, memory_type, `${memory_id}.md`)
      )
      expect(memoryIdIn(file_path)).toBe(memory_id)
    })

    // The IDs are literals: a changed form would give a second ID to a
    // proposal that is already written somewhere
    it.each([
      [TITLE, `MEM-TS-hac279c01a7-${SLUG}`],
      ['Café "build" \u{1f600}', 'MEM-TS-h33123684b3-caf-build'],
    ])('should give the title %j its pinned ID', (title, id) => {
      const options = proposal({ title })
      expect(writer.write(options).memory_id).toBe(id)
      expect(id.split('-')[2]).toBe(`h${expectedHash(options)}`)
    })
  })

  describe('different entries', () => {
    const changes: Array<[string, Record<string, unknown>]> = [
      ['title', { title: 'Linker stops' }],
      ['type', { memory_type: 'pattern' }],
      ['writer', { proposal: { origin: { ...ORIGIN, writer: 'other' } } }],
      ['run', { proposal: { origin: { ...ORIGIN, run_id: 'other' } } }],
      ['step', { proposal: { origin: { ...ORIGIN, step_id: 'other' } } }],
    ]

    // The sequence form gave the number 001 to both entries of each pair
    it.each(changes)(
      'should get different IDs in two projects when only the %s differs',
      (_name, overrides) => {
        const first = proposal()
        const second = proposal(overrides)
        expect(expectedHash(first)).not.toBe(expectedHash(second))
        const ids = [freshId(first), freshId(second)]
        // The hash itself differs, not only the prefix or the slug
        expect(ids.map(id => id.split('-')[2])).toEqual([
          `h${expectedHash(first)}`,
          `h${expectedHash(second)}`,
        ])
      }
    )

    it.each(changes)(
      'should get different IDs in two folders when only the %s differs',
      (_name, overrides) => {
        // At a commit with no entries, neither is a duplicate of the other
        const at = commit()
        const other = proposal(overrides)
        other.proposal = { ...other.proposal!, dir: 'two', at }
        const a = writer.write(proposal({}, { dir: 'one', at }))
        const b = writer.write(other)
        expect([a.deduplicated, b.deduplicated]).toEqual([false, false])
        expect(a.memory_id.split('-')[2]).not.toBe(b.memory_id.split('-')[2])
      }
    )

    it.each([' ', ',', ', ', '/', ':', '-', '|', '_'])(
      'should not run values together that are joined by %j',
      separator => {
        const joined = (left: string, right: string) =>
          `${left}${separator}${right}`
        const origins = [
          { writer: 'a', run_id: joined('b', 'c'), step_id: 'd' },
          { writer: joined('a', 'b'), run_id: 'c', step_id: 'd' },
          { writer: 'a', run_id: 'b', step_id: joined('c', 'd') },
        ]
        const ids = origins.map(origin => freshId(proposal({}, { origin })))
        expect(new Set(ids).size).toBe(3)
      }
    )

    it('should take the title as it is given', () => {
      // All of these have the same slug
      const titles = [
        'half pair',
        'Half pair',
        'half pair ',
        'half  pair',
        // UTF-8 holds neither half, and both would become the same character
        'half\ud800 pair',
        'half\ud801 pair',
      ]
      const ids = titles.map(title => freshId(proposal({ title })))
      expect(ids.every(id => id.endsWith('-half-pair'))).toBe(true)
      expect(new Set(ids).size).toBe(titles.length)
    })
  })

  describe('same proposal', () => {
    it.each([
      ['the memory folder', {}],
      ['a folder of its own', { dir: 'out' }],
    ])('should be written once to %s', (_name, place) => {
      const first = writer.write(proposal({}, place))
      expect(first.deduplicated).toBe(false)
      const old = new Date('2020-01-02T03:04:05.000Z')
      fs.utimesSync(first.file_path, old, old)
      const bytes = fs.readFileSync(first.file_path)

      expect(writer.write(proposal({}, place))).toEqual({
        memory_id: first.memory_id,
        file_path: first.file_path,
        deduplicated: true,
        existing_id: first.memory_id,
      })
      expect(fs.readFileSync(first.file_path)).toEqual(bytes)
      expect(fs.statSync(first.file_path).mtime).toEqual(old)
      expect(fs.readdirSync(path.dirname(first.file_path))).toEqual([
        `${first.memory_id}.md`,
      ])
    })

    it('should get the same ID in two projects and in two folders', () => {
      const at = commit()
      const one = writer.write(proposal({}, { dir: 'one', at }))
      const two = writer.write(proposal({}, { dir: 'two', at }))
      expect([one.deduplicated, two.deduplicated]).toEqual([false, false])
      expect(two.memory_id).toBe(one.memory_id)
      expect(two.file_path).not.toBe(one.file_path)
      expect(freshId(proposal())).toBe(one.memory_id)
    })

    it('should leave a file with other content at its path as it is', () => {
      const id = freshId(proposal())
      const file = path.join(typeDir(), `${id}.md`)
      const text = `---\nmemory_id: ${id}\nstatus: verified\n---\n\nBy hand\n`
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)

      expect(writer.write(proposal())).toEqual({
        memory_id: id,
        file_path: file,
        deduplicated: true,
        existing_id: id,
      })
      expect(fs.readFileSync(file, 'utf-8')).toBe(text)
    })

    it('should not look at the commit again', () => {
      commit()
      const unknown = { dir: 'out', at: 'no-such-branch' }
      // A first write reads the commit
      expect(() => writer.write(proposal({}, unknown))).toThrow('Not a commit')
      const first = writer.write(proposal({}, { dir: 'out', at: 'HEAD' }))
      expect(first.deduplicated).toBe(false)

      const repeat = {
        memory_id: first.memory_id,
        file_path: first.file_path,
        deduplicated: true,
        existing_id: first.memory_id,
      }
      expect(writer.write(proposal({}, unknown))).toEqual(repeat)
      // HEAD now holds an entry that a search would find
      writer.write(plain())
      commit()
      expect(writer.write(proposal({}, { dir: 'out', at: 'HEAD' }))).toEqual(
        repeat
      )
    })

    it('should neither write nor remove the index file', () => {
      const index = path.join(root, INDEX_FILE)
      writer.write(proposal())
      expect(fs.existsSync(index)).toBe(false)
      expect(writer.write(proposal()).deduplicated).toBe(true)
      expect(fs.existsSync(index)).toBe(false)

      new MemorySearcher(root).search({})
      const bytes = fs.readFileSync(index)
      expect(writer.write(proposal()).deduplicated).toBe(true)
      expect(fs.readFileSync(index)).toEqual(bytes)
    })

    it('should not write over a file that appears after the check', () => {
      // A link to nothing stands for that file: the check does not see it, and
      // the write finds it there
      const id = freshId(proposal())
      const file = path.join(typeDir(), `${id}.md`)
      const target = path.join(root, 'nowhere')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.symlinkSync(target, file)
      expect(fs.existsSync(file)).toBe(false)

      expect(writer.write(proposal())).toEqual({
        memory_id: id,
        file_path: file,
        deduplicated: true,
        existing_id: id,
      })
      expect(fs.existsSync(target)).toBe(false)
      expect(fs.readlinkSync(file)).toBe(target)
    })

    it('should throw when the folder of the type is a file', () => {
      // Also an EEXIST, and not one that means the proposal is there
      fs.mkdirSync(path.join(root, 'out'))
      fs.writeFileSync(path.join(root, 'out/troubleshooting'), 'x')
      expect(() => writer.write(proposal({}, { dir: 'out' }))).toThrow('EEXIST')
    })
  })

  describe('temporary file', () => {
    it.each([
      ['the memory folder', {}],
      ['a folder of its own', { dir: 'out' }],
    ])('should not stay in %s', (_name, place) => {
      const first = writer.write(proposal({}, place))
      const folder = path.dirname(first.file_path)
      const only = [`${first.memory_id}.md`]
      expect(first.deduplicated).toBe(false)
      expect(fs.readdirSync(folder)).toEqual(only)
      // Linked to one name, so the temporary one is not only hidden
      expect(fs.statSync(first.file_path).nlink).toBe(1)

      // A repeat, a duplicate and a refused proposal
      expect(writer.write(proposal({}, place)).existing_id).toBe(
        first.memory_id
      )
      if (!('dir' in place)) {
        const origin = { ...ORIGIN, run_id: 'run-other' }
        expect(writer.write(proposal({}, { origin })).existing_id).toBe(
          first.memory_id
        )
      }
      const frontmatter = { tags: 'no list' }
      expect(() => writer.write(proposal({ frontmatter }, place))).toThrow(
        /^Invalid proposal: /
      )
      expect(fs.readdirSync(folder)).toEqual(only)
    })

    it('should not replace a file that appears during the duplicate search', () => {
      const id = freshId(proposal())
      const file = path.join(typeDir(), `${id}.md`)
      // The search runs after the check of the path and before the write
      const search = vi
        .spyOn(MemorySearcher.prototype, 'search')
        .mockImplementation(() => {
          expect(fs.existsSync(file)).toBe(false)
          fs.mkdirSync(path.dirname(file), { recursive: true })
          fs.writeFileSync(file, 'Of another process\n')
          return []
        })
      try {
        expect(writer.write(proposal())).toEqual({
          memory_id: id,
          file_path: file,
          deduplicated: true,
          existing_id: id,
        })
        expect(search).toHaveBeenCalledTimes(1)
      } finally {
        search.mockRestore()
      }
      expect(fs.readFileSync(file, 'utf-8')).toBe('Of another process\n')
      expect(fs.readdirSync(typeDir())).toEqual([`${id}.md`])
    })

    describe.each(['empty', 'whole'])('left by a killed writer, %s', kind => {
      let id: string
      let leftover: string
      let text: string

      // Of a proposal whose hash is all digits, the nearest to a sequence number
      const options = () => proposal({}, { origin: DIGITS_ORIGIN })

      beforeEach(() => {
        const whole = new MemoryWriter(newRoot()).write(options())
        id = whole.memory_id
        expect(id).toBe(DIGITS_ID)
        text = kind === 'empty' ? '' : fs.readFileSync(whole.file_path, 'utf-8')
        leftover = path.join(typeDir(), `.${id}.md.0123456789ab.tmp`)
        fs.mkdirSync(typeDir(), { recursive: true })
        fs.writeFileSync(leftover, text)
      })

      afterEach(() => {
        expect(fs.readFileSync(leftover, 'utf-8')).toBe(text)
      })

      it('should not be read as an entry', () => {
        expect(new MemorySearcher(root).search({})).toEqual([])
        const at = commit()
        expect(git('ls-files')).toContain(path.basename(leftover))
        expect(new MemoryCommitReader(root).list({ at })).toEqual([])
        expect(() => writer.update(id, { status: 'unverified' })).toThrow(
          `Memory not found: ${id}`
        )
      })

      it('should not be counted as a sequence number', () => {
        expect(writer.write(plain({ title: 'One' })).memory_id).toBe(
          'MEM-TS-001-one'
        )
      })

      it('should not change a write of the same proposal', () => {
        const result = writer.write(options())
        expect(result).toEqual({
          memory_id: id,
          file_path: path.join(typeDir(), `${id}.md`),
          deduplicated: false,
        })
        expect(memoryIdIn(result.file_path)).toBe(id)
        expect(fs.readdirSync(typeDir()).sort()).toEqual([
          path.basename(leftover),
          `${id}.md`,
        ])
        expect(writer.write(options()).deduplicated).toBe(true)
      })
    })
  })

  describe('same proposal, changed since it was written', () => {
    const frontmatter = { category: 'build' }

    // The proposal in the memory folder, with a category that makes its
    // similarity low
    function writeAndChange(change: (text: string) => string = text => text) {
      const first = writer.write(proposal({ frontmatter }))
      writer.update(first.memory_id, { status: 'unverified', category: 'ci' })
      const text = change(fs.readFileSync(first.file_path, 'utf-8'))
      fs.writeFileSync(first.file_path, text)
      return { ...first, text }
    }

    it('should count with its low similarity only for the same proposal', () => {
      writeAndChange()
      const origin = { ...ORIGIN, run_id: 'run-other' }
      const place = { origin, dir: 'out' }
      expect(writer.write(proposal({ frontmatter }, place)).deduplicated).toBe(
        false
      )
    })

    it.each([
      ['another category', (text: string) => text],
      [
        'another type',
        (text: string) =>
          text.replace('memory_type: troubleshooting', 'memory_type: pattern'),
      ],
      [
        'its ID under the legacy key only',
        (text: string) => text.replace('\nmemory_id: ', '\nid: '),
      ],
    ])('should be found at a commit with %s', (name, change) => {
      const { memory_id, file_path, text } = writeAndChange(change)
      expect(text.includes('\nmemory_type: pattern\n')).toBe(
        name === 'another type'
      )
      expect(text.includes('\nid: ')).toBe(name.startsWith('its ID'))
      const at = commit()

      expect(
        writer.write(proposal({ frontmatter }, { dir: 'out', at: 'HEAD' }))
      ).toEqual({
        memory_id,
        file_path: `${MEMORY_DIR}/troubleshooting/${memory_id}.md`,
        deduplicated: true,
        existing_id: memory_id,
        existing_commit: at,
      })
      expect(fs.existsSync(path.join(root, 'out'))).toBe(false)
      expect(fs.readFileSync(file_path, 'utf-8')).toBe(text)
      expect(git('status', '--porcelain', 'out', MEMORY_DIR)).toBe('')
    })

    it.each([
      ['another category', (text: string) => text],
      [
        'another type',
        (text: string) =>
          text.replace('memory_type: troubleshooting', 'memory_type: pattern'),
      ],
      [
        'its ID under the legacy key only',
        (text: string) => text.replace('\nmemory_id: ', '\nid: '),
      ],
    ])('should be found in the working tree with %s', (name, change) => {
      const { memory_id, file_path, text } = writeAndChange(change)
      expect(text.includes('\nmemory_type: pattern\n')).toBe(
        name === 'another type'
      )
      expect(writer.write(proposal({ frontmatter }, { dir: 'out' }))).toEqual({
        memory_id,
        file_path,
        deduplicated: true,
        existing_id: memory_id,
      })
      expect(fs.existsSync(path.join(root, 'out'))).toBe(false)
      expect(fs.readFileSync(file_path, 'utf-8')).toBe(text)
    })

    it('should be found before an entry that is only similar', () => {
      const { memory_id } = writeAndChange()
      // The same title and type, and an ID that sorts before the proposal's
      const similar = 'MEM-TS-001-build-fails'
      fs.writeFileSync(
        path.join(typeDir(), `${similar}.md`),
        [
          '---',
          `title: ${TITLE}`,
          'description: An older entry',
          'memory_type: troubleshooting',
          `memory_id: ${similar}`,
          'status: verified',
          'category: build',
          '---',
          '',
          'Text',
          '',
        ].join('\n')
      )
      const at = commit()
      const entries = new MemoryCommitReader(root).list({ at })
      expect(entries.map(entry => entry.frontmatter.memory_id)).toEqual([
        similar,
        memory_id,
      ])

      const place = { dir: 'out', at }
      const result = writer.write(proposal({ frontmatter }, place))
      expect(result.existing_id).toBe(memory_id)
      expect(result.deduplicated).toBe(true)

      // For a proposal of another run, the similar entry is the duplicate
      const origin = { ...ORIGIN, run_id: 'run-other' }
      const other = writer.write(
        proposal({ frontmatter }, { ...place, origin })
      )
      expect(other.existing_id).toBe(similar)
      expect(fs.existsSync(path.join(root, 'out'))).toBe(false)
    })
  })

  describe('what the ID does not depend on', () => {
    it.each([
      ['description', { description: 'Other' }],
      ['body', { body: 'Other' }],
      ['front matter', { frontmatter: { category: 'build', tags: ['a'] } }],
    ])('should give the same ID with another %s', (_name, overrides) => {
      expect(freshId(proposal(overrides))).toBe(freshId(proposal()))
    })

    it('should give the same ID with dir, with at and beside other entries', () => {
      const id = freshId(proposal())
      const at = commit()
      const place = { dir: path.join(root, 'out') }
      writer.write(plain({ title: 'Linker stops' }))
      writer.write(proposal({ title: 'Cache is stale' }, place))

      expect(writer.write(proposal({}, place)).memory_id).toBe(id)
      expect(writer.write(proposal({}, { at })).memory_id).toBe(id)
      expect(fs.readdirSync(typeDir())).toHaveLength(2)
      expect(fs.readdirSync(typeDir(place.dir))).toHaveLength(2)
    })

    it('should give the same ID on another day', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const [one, two] = ['2024-03-05', '2025-11-30'].map(day => {
        vi.setSystemTime(new Date(`${day}T10:00:00.000Z`))
        const result = new MemoryWriter(newRoot()).write(proposal())
        expect(fs.readFileSync(result.file_path, 'utf-8')).toContain(
          `\ncreated: ${day}\n`
        )
        return result.memory_id
      })
      expect(two).toBe(one)
    })
  })

  describe('beside sequence IDs', () => {
    it('should not be taken as a sequence number when all digits', () => {
      const origin = DIGITS_ORIGIN
      expect(writer.write(proposal({}, { origin })).memory_id).toBe(DIGITS_ID)
      expect(writer.write(plain({ title: 'One' })).memory_id).toBe(
        'MEM-TS-001-one'
      )
      expect(writer.write(plain({ title: 'Two' })).memory_id).toBe(
        'MEM-TS-002-two'
      )
    })

    it('should keep each kind of ID apart in one folder', () => {
      // A plain write compares categories, and these keep the entries apart
      const at = commit()
      const add = (title: string) =>
        writer.write(plain({ title, frontmatter: { category: title } }))
      const propose = (title: string) =>
        writer.write(proposal({ title }, { at }))

      expect(add('One').memory_id).toBe('MEM-TS-001-one')
      const a = propose('Linker stops')
      expect(add('Two').memory_id).toBe('MEM-TS-002-two')
      const b = propose('Cache is stale')
      expect(add('Three').memory_id).toBe('MEM-TS-003-three')

      expect(a.memory_id).toBe(freshId(proposal({ title: 'Linker stops' })))
      expect(b.memory_id).toBe(freshId(proposal({ title: 'Cache is stale' })))
      expect(fs.readdirSync(typeDir())).toHaveLength(5)
    })

    it('should leave the ID of a plain write as it was', () => {
      expect(writer.write(plain()).memory_id).toBe(`MEM-TS-001-${SLUG}`)
    })

    it('should be found, listed and updated like an old ID', () => {
      const old = writer.write(plain({ title: 'One' }))
      const { memory_id, file_path } = writer.write(proposal())
      const ids = [old.memory_id, memory_id]

      const found = new MemorySearcher(root).search({})
      expect(found.map(r => r.entry.frontmatter.memory_id).sort()).toEqual(ids)
      const listed = new MemoryCommitReader(root).list({ at: commit() })
      expect(listed.map(entry => entry.frontmatter.memory_id)).toEqual(ids)

      const before = fs.readFileSync(old.file_path, 'utf-8')
      writer.update(memory_id, { status: 'unverified' })
      expect(fs.readFileSync(file_path, 'utf-8')).toContain(
        '\nstatus: unverified\n'
      )
      expect(memoryIdIn(file_path)).toBe(memory_id)
      expect(fs.readFileSync(old.file_path, 'utf-8')).toBe(before)

      writer.update(old.memory_id, { status: 'verified' })
      expect(fs.readFileSync(old.file_path, 'utf-8')).toContain(
        '\nstatus: verified\n'
      )
    })
  })

  // The same proposal never gets as far as the duplicate search, so these come
  // from another run
  describe('duplicate search for a proposal of another run', () => {
    const origin = { ...ORIGIN, run_id: 'run-other' }

    // Name, the entry that is there, the proposal of the other run
    type Overrides = Record<string, unknown>
    const pairs: Array<[string, Overrides, Overrides]> = [
      ...[
        {},
        { title: 'Say "hi"' },
        { title: '"Build"' },
        { title: 'Build ' },
        { frontmatter: { category: 'a "b"' } },
        ...[['say "x"'], [' x '], [], [''], ['[]']].map(symptoms => ({
          frontmatter: { symptoms },
        })),
      ].map((same): [string, Overrides, Overrides] => [
        `the same content and ${JSON.stringify(same)}`,
        same,
        same,
      ]),
      [
        'symptoms on one side only',
        { frontmatter: { symptoms: [] } },
        { frontmatter: { symptoms: ['the build stops'] } },
      ],
    ]

    it.each(pairs)('should find the entry with %s', (_name, first, second) => {
      const existing = writer.write(proposal(first))
      const result = writer.write(proposal(second, { origin }))
      expect(result).toEqual({
        memory_id: existing.memory_id,
        file_path: existing.file_path,
        deduplicated: true,
        existing_id: existing.memory_id,
      })
      expect(result.memory_id).not.toBe(freshId(proposal(second, { origin })))
      expect(fs.readdirSync(typeDir())).toHaveLength(1)
    })
  })

  describe('refused proposal', () => {
    it.each([
      ['a status', { frontmatter: { status: 'verified' } }],
      ['a line break in the title', { title: 'one\ntwo' }],
      ['tags read back as a text', { frontmatter: { tags: 'one' } }],
    ])('should leave no file and no folder with %s', (_name, overrides) => {
      for (const place of [{}, { dir: 'out' }]) {
        expect(() => writer.write(proposal(overrides, place))).toThrow(
          /^Invalid proposal: /
        )
      }
      expect(fs.readdirSync(root)).toEqual([])
    })

    it('should be refused also when its file is there', () => {
      writer.write(proposal())
      expect(() =>
        writer.write(proposal({ frontmatter: { status: 'draft' } }))
      ).toThrow(/^Invalid proposal: /)
    })
  })
})
