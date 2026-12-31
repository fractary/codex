import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MemoryCommitReader } from '../../../src/memory/commit-reader.js'
import { MemorySearcher } from '../../../src/memory/searcher.js'
import type {
  MemoryCommitEntry,
  MemoryCommitSearchResult,
  MemorySearchQuery,
} from '../../../src/memory/types.js'

const MEMORY_DIR = '.fractary/codex/memory'
const CACHE_DIR = '.fractary/codex/cache'

// Settings on each call, so the machine's own configuration has no effect.
const GIT_SETTINGS = [
  'user.name=Test',
  'user.email=test@example.com',
  'commit.gpgsign=false',
  'tag.gpgsign=false',
  'core.autocrlf=false',
  'init.defaultBranch=main',
].flatMap(setting => ['-c', setting])

function canSymlink(): boolean {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-link-'))
  try {
    fs.symlinkSync('target', path.join(dir, 'link'))
    return true
  } catch {
    return false
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe('memory/commit-reader', () => {
  let root: string
  let reader: MemoryCommitReader

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-commit-'))
    git('init', '-q')
    reader = new MemoryCommitReader(root)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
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
    git('add', '-A')
    git('commit', '-q', '--allow-empty', '-m', 'Change entries')
    return git('rev-parse', 'HEAD')
  }

  function writeFile(relativePath: string, content: string): string {
    const file = path.join(root, relativePath)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, 'utf-8')
    return file
  }

  function entryText(id: string, lines: string[] = [], body = 'Body'): string {
    return ['---', `memory_id: ${id}`, ...lines, '---', '', body, ''].join('\n')
  }

  function writeEntry(id: string, lines: string[] = [], body?: string): string {
    return writeFile(
      `${MEMORY_DIR}/troubleshooting/${id}.md`,
      entryText(id, lines, body)
    )
  }

  function listIds(at = 'HEAD'): string[] {
    return reader.list({ at }).map(e => e.frontmatter.memory_id)
  }

  function idsOf(results: MemoryCommitSearchResult[]): string[] {
    return results.map(r => r.entry.frontmatter.memory_id)
  }

  function only(at = 'HEAD'): MemoryCommitEntry {
    const entries = reader.list({ at })
    expect(entries).toHaveLength(1)
    return entries[0]!
  }

  // Every file and folder under the root, .git included.
  function snapshot(): Record<string, string> {
    const files: Record<string, string> = {}
    const walk = (dir: string): void => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name)
        const name = path.relative(root, full)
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

  describe('acceptance', () => {
    it('should return the committed text of an entry changed in the working tree', () => {
      writeEntry('a', ['title: Committed title'], 'Committed body')
      const at = commit()
      writeEntry('a', ['title: Changed title'], 'Changed body')

      const results = reader.search({ at, text: 'committed title' })
      expect(results).toHaveLength(1)
      expect(results[0]!.entry.frontmatter.title).toBe('Committed title')
      expect(results[0]!.entry.body).toBe('\nCommitted body\n')
      // 10 for local, 5 for the title
      expect(results[0]!.score).toBe(15)
    })

    it('should change no file in the project', () => {
      writeEntry('a', ['title: One'])
      writeEntry('b', ['title: Two'])
      const at = commit()
      // A new time and an unstaged change, which could tempt git to refresh
      // its index.
      fs.utimesSync(writeEntry('a', ['title: One']), new Date(), new Date())
      writeEntry('b', ['title: Changed'])

      const before = snapshot()
      expect(Object.keys(before)).toContain(path.join('.git', 'index'))
      expect(reader.list({ at })).toHaveLength(2)
      expect(reader.search({ at, text: 'one' })).toHaveLength(2)

      const after = snapshot()
      expect(after).toEqual(before)
      expect(fs.existsSync(path.join(root, CACHE_DIR))).toBe(false)
      expect(
        Object.keys(after).filter(name => name.endsWith('memory-index.json'))
      ).toEqual([])
    })

    it('should return the same list from two calls', () => {
      for (const id of ['c', 'a', 'd', 'b']) {
        writeEntry(id, ['title: Same', `success_count: ${id === 'd' ? 3 : 1}`])
      }
      const at = commit()

      expect(reader.list({ at })).toEqual(reader.list({ at }))
      const first = reader.search({ at, text: 'same' })
      const second = new MemoryCommitReader(root).search({ at, text: 'same' })
      expect(first).toHaveLength(4)
      expect(second).toEqual(first)
    })
  })

  describe('order', () => {
    it('should order equal scores by ID, not by file name', () => {
      writeFile(`${MEMORY_DIR}/1.md`, entryText('c'))
      writeFile(`${MEMORY_DIR}/2.md`, entryText('a'))
      writeFile(`${MEMORY_DIR}/3.md`, entryText('b'))
      writeFile(`${MEMORY_DIR}/4.md`, entryText('z', ['success_count: 5']))
      commit()

      expect(idsOf(reader.search({ at: 'HEAD' }))).toEqual(['z', 'a', 'b', 'c'])
      expect(listIds()).toEqual(['a', 'b', 'c', 'z'])
    })

    it('should compare IDs by code units, not by locale', () => {
      writeFile(`${MEMORY_DIR}/1.md`, entryText('b'))
      writeFile(`${MEMORY_DIR}/2.md`, entryText('B'))
      writeFile(`${MEMORY_DIR}/3.md`, entryText('é'))
      writeFile(`${MEMORY_DIR}/4.md`, entryText('a'))
      commit()

      expect(listIds()).toEqual(['B', 'a', 'b', 'é'])
    })

    it('should order equal IDs by path', () => {
      writeFile(`${MEMORY_DIR}/b.md`, entryText('same'))
      writeFile(`${MEMORY_DIR}/a.md`, entryText('same'))
      commit()

      const expected = [`${MEMORY_DIR}/a.md`, `${MEMORY_DIR}/b.md`]
      expect(reader.list({ at: 'HEAD' }).map(e => e.path)).toEqual(expected)
      expect(
        reader.search({ at: 'HEAD' }).map(result => result.entry.path)
      ).toEqual(expected)
    })

    it('should use the legacy id, and put entries with no ID first', () => {
      const files = {
        '1.md': '---\nid: m\n---\n',
        '2.md': '---\nmemory_id: z\nid: a\n---\n',
        '3.md': '---\ntitle: No ID\n---\n',
        '4.md': '---\nmemory_id: 5\n---\n',
        '5.md': '---\nmemory_id:\nid: n\n---\n',
        '6.md': '---\ntitle: No ID\n---\n',
      }
      for (const [name, content] of Object.entries(files)) {
        writeFile(`${MEMORY_DIR}/${name}`, content)
      }
      commit()

      const expected = ['3.md', '6.md', '4.md', '1.md', '5.md', '2.md']
      expect(
        reader.list({ at: 'HEAD' }).map(e => path.posix.basename(e.path))
      ).toEqual(expected)
      expect(
        reader
          .search({ at: 'HEAD' })
          .map(r => path.posix.basename(r.entry.path))
      ).toEqual(expected)
    })

    it('should put an entry whose score is not a number last', () => {
      writeEntry('a', ['success_count: many'])
      writeEntry('b', ['success_count: 1'])
      writeEntry('c', ['success_count: 2'])
      commit()

      expect(idsOf(reader.search({ at: 'HEAD' }))).toEqual(['c', 'b', 'a'])
    })
  })

  describe('working tree', () => {
    it('should return an entry deleted in the working tree', () => {
      const file = writeEntry('a')
      commit()
      fs.rmSync(file)

      expect(listIds()).toEqual(['a'])
    })

    it('should not return a new entry that is not committed', () => {
      writeEntry('a')
      commit()
      writeEntry('b')

      expect(listIds()).toEqual(['a'])
    })

    it('should not see a change that is staged and not committed', () => {
      writeEntry('a', ['title: Committed'])
      commit()
      writeEntry('a', ['title: Staged'])
      writeEntry('b')
      git('add', '-A')

      expect(only().frontmatter.title).toBe('Committed')
    })

    it('should not return synced entries, committed or not', () => {
      writeEntry('a')
      writeFile(
        `${CACHE_DIR}/projects/org-a/project-a/${MEMORY_DIR}/b.md`,
        entryText('b')
      )
      commit()

      expect(listIds()).toEqual(['a'])
    })
  })

  describe('commits', () => {
    it('should return the state of each commit', () => {
      writeEntry('a', ['title: First'])
      const first = commit()
      writeEntry('a', ['title: Second'])
      writeEntry('b')
      const second = commit()

      expect(only(first).frontmatter.title).toBe('First')
      expect(listIds(second)).toEqual(['a', 'b'])
      expect(reader.list({ at: second })[0]!.frontmatter.title).toBe('Second')
    })

    it('should accept anything git resolves to a commit', () => {
      writeEntry('a')
      const first = commit()
      git('tag', 'light')
      git('tag', '-a', 'annotated', '-m', 'A tag')
      git('branch', 'other')
      writeEntry('b')
      const second = commit()

      const names = [
        first,
        first.slice(0, 10),
        'light',
        'annotated',
        'other',
        'HEAD~1',
      ]
      for (const at of names) {
        expect(reader.resolveCommit(at)).toBe(first)
        expect(listIds(at)).toEqual(['a'])
      }
      expect(reader.resolveCommit('main')).toBe(second)
      expect(listIds('main')).toEqual(['a', 'b'])
    })
  })

  describe('errors', () => {
    it.each(['unknown', '0123456789012345678901234567890123456789', 'HEAD~9'])(
      'should throw for %s, which names no commit',
      at => {
        writeEntry('a')
        commit()

        expect(() => reader.resolveCommit(at)).toThrow(`Not a commit: ${at}`)
        expect(() => reader.list({ at })).toThrow(`Not a commit: ${at}`)
        expect(() => reader.search({ at })).toThrow(`Not a commit: ${at}`)
      }
    )

    it.each(['', undefined, null, 5])('should throw when at is %j', at => {
      commit()

      expect(() => reader.resolveCommit(at as string)).toThrow(
        'must be a non-empty string'
      )
    })

    it.each(['--help', '-h', '--output=x', '--all', '--git-dir'])(
      'should not read %s as an option',
      at => {
        writeEntry('a')
        commit()
        const before = snapshot()

        expect(() => reader.list({ at })).toThrow(`Not a commit: ${at}`)
        expect(snapshot()).toEqual(before)
      }
    )

    it('should throw for a negated commit and for a range', () => {
      writeEntry('a')
      commit()

      expect(() => reader.resolveCommit('^HEAD')).toThrow('Not a commit')
      expect(() => reader.resolveCommit('HEAD..HEAD')).toThrow('Not a commit')
    })

    it('should throw for the ID of a blob or a tree', () => {
      writeEntry('a')
      commit()
      const tree = git('rev-parse', 'HEAD^{tree}')
      const blob = only().blob

      expect(() => reader.list({ at: tree })).toThrow(`Not a commit: ${tree}`)
      expect(() => reader.list({ at: blob })).toThrow(`Not a commit: ${blob}`)
    })

    it('should throw in a repository with no commit', () => {
      expect(() => reader.list({ at: 'HEAD' })).toThrow('Not a commit: HEAD')
    })

    it('should throw for a folder that is not a repository', () => {
      fs.rmSync(path.join(root, '.git'), { recursive: true, force: true })

      expect(() => reader.resolveCommit('HEAD')).toThrow(
        `Not a git repository: ${root}`
      )
    })

    it('should throw for a project root that does not exist', () => {
      const missing = path.join(root, 'missing')

      expect(() =>
        new MemoryCommitReader(missing).resolveCommit('HEAD')
      ).toThrow(`Project root does not exist: ${missing}`)
    })

    it('should throw when git is not on the path', () => {
      commit()
      vi.stubEnv('PATH', path.join(root, 'missing'))

      expect(() => reader.resolveCommit('HEAD')).toThrow(
        'git was not found on the path'
      )
    })

    it('should throw when the content of an entry is missing from git', () => {
      writeEntry('a')
      commit()
      const { blob } = only()
      fs.rmSync(
        path.join(root, '.git/objects', blob.slice(0, 2), blob.slice(2)),
        { force: true }
      )

      expect(() => reader.list({ at: 'HEAD' })).toThrow(
        `Cannot read git object ${blob}`
      )
    })
  })

  describe('folders', () => {
    it('should read a project root that is a subfolder of the repository', () => {
      writeEntry('outside')
      writeFile(`packages/one/${MEMORY_DIR}/a.md`, entryText('inside'))
      commit()

      reader = new MemoryCommitReader(path.join(root, 'packages/one'))
      expect(only().frontmatter.memory_id).toBe('inside')
      expect(only().path).toBe(`packages/one/${MEMORY_DIR}/a.md`)
    })

    it.each(['notes/memory', './notes/memory/', '/notes/memory'])(
      'should read the memoryDir %s',
      memoryDir => {
        writeEntry('default')
        writeFile('notes/memory/a.md', entryText('custom'))
        writeFile('notes/memory-other/b.md', entryText('other'))
        commit()

        reader = new MemoryCommitReader(root, { memoryDir })
        expect(listIds()).toEqual(['custom'])
      }
    )

    it('should read the whole project when memoryDir is the project root', () => {
      writeFile('a.md', entryText('a'))
      writeFile('docs/b.md', entryText('b'))
      commit()

      reader = new MemoryCommitReader(root, { memoryDir: '.' })
      expect(listIds()).toEqual(['a', 'b'])
    })

    it('should return nothing when the commit has no memory folder', () => {
      writeFile('other.txt', 'Other')
      const at = commit()
      writeEntry('a')
      commit()

      expect(reader.list({ at })).toEqual([])
      expect(reader.search({ at })).toEqual([])
    })

    it('should return nothing when the folder holds no entry', () => {
      writeFile(`${MEMORY_DIR}/README.txt`, 'Notes')
      commit()

      expect(reader.list({ at: 'HEAD' })).toEqual([])
    })
  })

  describe('files', () => {
    it('should read only files that end in .md, at any depth', () => {
      writeFile(`${MEMORY_DIR}/a.md`, entryText('a'))
      writeFile(`${MEMORY_DIR}/x/y/b.md`, entryText('b'))
      writeFile(`${MEMORY_DIR}/c.txt`, entryText('c'))
      writeFile(`${MEMORY_DIR}/d.mdx`, entryText('d'))
      writeFile(`${MEMORY_DIR}/e.MD`, entryText('e'))
      commit()

      expect(listIds()).toEqual(['a', 'b'])
    })

    it('should ignore a file that is no entry', () => {
      writeEntry('a')
      writeFile(`${MEMORY_DIR}/README.md`, '# Notes\n')
      writeFile(`${MEMORY_DIR}/empty.md`, '')
      writeFile(`${MEMORY_DIR}/b.md`, '---\nstatus: verified\n---\n')
      commit()

      expect(listIds()).toEqual(['a'])
    })

    it.skipIf(!canSymlink())('should ignore a symbolic link', () => {
      writeEntry('a')
      // The link's own text would be a valid entry, if it were read.
      fs.symlinkSync(
        '---\nmemory_id: link\n---',
        path.join(root, MEMORY_DIR, 'link.md')
      )
      fs.symlinkSync(
        'troubleshooting/a.md',
        path.join(root, MEMORY_DIR, 'other.md')
      )
      commit()
      expect(git('ls-files', '-s')).toContain('120000')

      expect(listIds()).toEqual(['a'])
    })

    it('should read paths with spaces and non-ASCII characters', () => {
      const names = ['two words.md', 'café/naïve.md', '記憶.md']
      names.forEach((name, i) =>
        writeFile(`${MEMORY_DIR}/${name}`, entryText(`e${i}`))
      )
      commit()

      expect(reader.list({ at: 'HEAD' }).map(e => e.path)).toEqual(
        names.map(name => `${MEMORY_DIR}/${name}`)
      )
    })

    it('should give the blob ID and the path from the repository root', () => {
      const file = writeEntry('a')
      commit()
      const expected = git('hash-object', '--no-filters', file)
      writeEntry('a', ['title: Changed'])

      expect(only().blob).toBe(expected)
      expect(only().path).toBe(`${MEMORY_DIR}/troubleshooting/a.md`)
    })

    it('should read an entry larger than 1 MiB, and the one after it', () => {
      // Two bytes for each character, so bytes and characters differ
      const body = 'é'.repeat(1024 * 1024)
      writeEntry('a', [], body)
      writeEntry('b', [], 'After')
      commit()

      const entries = reader.list({ at: 'HEAD' })
      expect(entries).toHaveLength(2)
      expect(entries[0]!.body === `\n${body}\n`).toBe(true)
      expect(entries[1]!.body).toBe('\nAfter\n')
    })

    it('should read a few hundred entries', () => {
      const ids = Array.from(
        { length: 300 },
        (_, i) => `e${String(i).padStart(3, '0')}`
      )
      for (const id of ids) writeEntry(id, [`title: Title ${id}`], `In ${id}`)
      commit()

      const entries = reader.list({ at: 'HEAD' })
      expect(entries.map(e => e.frontmatter.memory_id)).toEqual(ids)
      expect(entries.map(e => e.body)).toEqual(ids.map(id => `\nIn ${id}\n`))
    })
  })

  describe('body', () => {
    function bodyOf(content: string): string {
      writeFile(`${MEMORY_DIR}/a.md`, content)
      commit()
      return only().body
    }

    it('should drop only the line break that ends the closing line', () => {
      expect(bodyOf('---\nid: a\n---\n\n\n  Text  \n\n')).toBe(
        '\n\n  Text  \n\n'
      )
      expect(bodyOf('---\nid: a\n---\nText')).toBe('Text')
    })

    it('should be empty when nothing follows the front matter', () => {
      expect(bodyOf('---\nid: a\n---')).toBe('')
      expect(bodyOf('---\nid: a\n---\n')).toBe('')
    })

    it('should keep CRLF line breaks', () => {
      expect(bodyOf('---\r\nid: a\r\n---\r\n\r\nOne\r\nTwo\r\n')).toBe(
        '\r\nOne\r\nTwo\r\n'
      )
      expect(only().frontmatter).toEqual({ id: 'a' })
    })

    it('should keep a later --- line', () => {
      expect(bodyOf('---\nid: a\n---\nOne\n---\nTwo\n')).toBe('One\n---\nTwo\n')
    })

    // The parser ends the block at any line that starts with ---.
    it('should keep what follows --- on the closing line', () => {
      expect(bodyOf('---\nid: a\n--- more\nText\n')).toBe(' more\nText\n')
    })
  })

  describe('limit', () => {
    beforeEach(() => {
      for (let i = 10; i < 35; i++) writeEntry(`e${i}`)
      commit()
    })

    it('should return 20 results when there is no limit', () => {
      expect(reader.search({ at: 'HEAD' })).toHaveLength(20)
      expect(reader.search({ at: 'HEAD', limit: undefined })).toHaveLength(20)
    })

    it('should return the first results up to the limit', () => {
      expect(idsOf(reader.search({ at: 'HEAD', limit: 2 }))).toEqual([
        'e10',
        'e11',
      ])
      expect(reader.search({ at: 'HEAD', limit: 100 })).toHaveLength(25)
    })

    it('should return nothing when the limit is 0', () => {
      expect(reader.search({ at: 'HEAD', limit: 0 })).toEqual([])
    })

    it.each([-1, 1.5, NaN, Infinity, '5', null])(
      'should throw when the limit is %s',
      limit => {
        expect(() =>
          reader.search({ at: 'HEAD', limit: limit as number })
        ).toThrow('Invalid limit')
      }
    )

    it('should list every entry', () => {
      expect(reader.list({ at: 'HEAD' })).toHaveLength(25)
    })
  })

  describe('agreement with MemorySearcher', () => {
    const queries: MemorySearchQuery[] = [
      {},
      { memory_type: 'pattern' },
      { category: 'build' },
      { phase: 'build' },
      { agent: 'builder' },
      { tags: ['modules', 'cache'] },
      { status: 'verified' },
      { text: 'missing module' },
      { text: 'cache' },
      { text: 'no match at all' },
      { memory_type: 'pattern', phase: 'build', text: 'module' },
      { agent: 'builder', status: 'draft', tags: ['cache'] },
    ]

    it('should give the same entries and scores for the same query', () => {
      writeEntry('a', [
        'title: Missing module',
        'description: A missing module stops the build',
        'memory_type: pattern',
        'category: build',
        'status: verified',
        'success_count: 3',
        'phases:',
        '  - build',
        'agents:',
        '  - builder',
        'tags:',
        '  - modules',
        'symptoms:',
        '  - missing module',
        'keywords:',
        '  - module',
      ])
      writeEntry('b', [
        'title: Stale cache',
        'memory_type: convention',
        'status: draft',
        'success_count: 50',
        'phase: build',
        'agent: builder',
        'tags:',
        '  - cache',
        'keywords:',
        '  - cache',
      ])
      writeEntry('c', [
        'memory_type: pattern',
        'category: "build"',
        'verified: true',
        'phases: []',
        'phase: build',
        'success_count: -2',
      ])
      writeEntry('d', ['status: deprecated', 'tags: [modules, cache]'])
      writeEntry('e')
      commit()

      const searcher = new MemorySearcher(root)
      const seen = new Set<string>()
      for (const query of queries) {
        const expected = new Map(
          searcher
            .search({ ...query, limit: 100 })
            .map(r => [r.entry.frontmatter.memory_id, r.score])
        )
        const actual = new Map(
          reader
            .search({ ...query, at: 'HEAD', limit: 100 })
            .map(r => [r.entry.frontmatter.memory_id, r.score])
        )
        expect(actual).toEqual(expected)
        for (const id of actual.keys()) seen.add(id)
      }
      expect([...seen].sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
    })
  })
})
