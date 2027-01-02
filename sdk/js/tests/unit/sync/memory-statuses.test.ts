import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { calculateContentHash } from '../../../src/cache/entry.js'
import { createLocalStorage } from '../../../src/storage/local.js'
import { createSyncManager } from '../../../src/sync/manager.js'
import { createSyncPlan, type FileInfo } from '../../../src/sync/planner.js'
import {
  DEFAULT_SYNC_CONFIG,
  type SyncOptions,
  type SyncPlan,
} from '../../../src/sync/types.js'

const KEY = 'sync.to_codex.memory_statuses'
const KEPT = ['unverified', 'verified']

/** An entry, with its status as it stands in the file */
const entry = (status?: string) =>
  [
    '---',
    'title: A title',
    'memory_id: MEM-TS-001-a-title',
    'memory_type: troubleshooting',
    ...(status === undefined ? [] : [`status: ${status}`]),
    '---',
    '',
    'Body',
    '',
  ].join('\n')

describe('sync.to_codex.memory_statuses', () => {
  let temp: string
  let project: string
  let codex: string

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-statuses-'))
    project = path.join(temp, 'project')
    codex = path.join(temp, 'codex')
    await fs.mkdir(project)
    await fs.mkdir(codex)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(temp, { recursive: true, force: true })
  })

  async function write(
    root: string,
    files: Record<string, string>
  ): Promise<FileInfo[]> {
    const infos: FileInfo[] = []
    for (const [file, content] of Object.entries(files)) {
      const full = path.join(root, file)
      await fs.mkdir(path.dirname(full), { recursive: true })
      await fs.writeFile(full, content)
      infos.push({
        path: file,
        size: Buffer.byteLength(content),
        mtime: 1,
        hash: calculateContentHash(Buffer.from(content)),
      })
    }
    return infos
  }

  const listCodex = async () =>
    (await fs.readdir(codex, { recursive: true, withFileTypes: true }))
      .filter(item => item.isFile())
      .map(item => path.relative(codex, path.join(item.parentPath, item.name)))
      .sort()

  function manage(statuses?: unknown) {
    const storage = createLocalStorage({ baseDir: project })
    const readText = vi.spyOn(storage, 'readText')
    const manager = createSyncManager({
      localStorage: storage,
      config: {
        to_codex: {
          include: ['**/*'],
          ...(statuses === undefined ? {} : { memory_statuses: statuses }),
        } as never,
      },
    })
    return { manager, readText }
  }

  /** Plan a send of files that the caller matched, as the CLI does */
  async function plan(
    statuses: unknown,
    local: Record<string, string>,
    sent: Record<string, string> = {},
    options: SyncOptions = {}
  ): Promise<SyncPlan> {
    const sourceFiles = await write(project, local)
    const targetFiles = await write(codex, sent)
    return manage(statuses).manager.createPlan(
      'org',
      'project',
      project,
      targetFiles,
      { direction: 'to-codex', sourceFiles, ...options }
    )
  }

  const operations = (result: SyncPlan) =>
    result.files.map(file => `${file.operation} ${file.path}`)

  describe('without the key', () => {
    it('gives the plan of the planner and reads no file', async () => {
      const sourceFiles = await write(project, {
        'memory/draft.md': entry('draft'),
        'memory/none.md': entry(),
        'docs/a.md': '# A',
      })
      const targetFiles = await write(codex, {
        'memory/draft.md': entry('verified'),
        'docs/old.md': '# Old',
      })
      const options: SyncOptions = { direction: 'to-codex', sourceFiles }
      const { manager, readText } = manage()

      const { estimatedTime, ...result } = await manager.createPlan(
        'org',
        'project',
        project,
        targetFiles,
        options
      )

      expect(result).toEqual(
        createSyncPlan(sourceFiles, targetFiles, options, DEFAULT_SYNC_CONFIG)
      )
      expect(estimatedTime).toBeGreaterThan(0)
      expect(operations(result)).toEqual([
        'update memory/draft.md',
        'create memory/none.md',
        'create docs/a.md',
      ])
      expect(readText).not.toHaveBeenCalled()
    })
  })

  describe('which entries are sent', () => {
    it.each(['draft', 'unverified', 'verified', 'deprecated'])(
      'sends %s when it is in the list only',
      async status => {
        const file = { 'memory/a.md': entry(status) }
        const others = ['draft', 'unverified', 'verified', 'deprecated'].filter(
          other => other !== status
        )

        expect(operations(await plan([status], file))).toEqual([
          'create memory/a.md',
        ])

        const heldBack = await plan(others, file)
        expect(heldBack).toMatchObject({
          files: [],
          totalFiles: 0,
          totalBytes: 0,
        })
        expect(heldBack.skipped).toEqual([
          {
            path: 'memory/a.md',
            operation: 'skip',
            size: Buffer.byteLength(entry(status)),
            reason: `status "${status}" is not in ${KEY}`,
          },
        ])
      }
    )

    it.each([
      ['no status', undefined, `entry has no status`],
      ['an empty status', '', `entry has no status`],
      ['a list', '[verified]', 'status of the entry is not a text'],
      ['a boolean', 'true', 'status of the entry is not a text'],
      ['another text', 'Verified', 'status "Verified" is not in'],
    ])('holds back an entry with %s', async (_name, status, reason) => {
      const result = await plan(KEPT, { 'memory/a.md': entry(status) })
      expect(result.files).toEqual([])
      expect(result.skipped).toHaveLength(1)
      expect(result.skipped[0]!.reason).toContain(reason)
      expect(result.skipped[0]!.reason).toContain(KEY)
    })

    it('sends no entry for an empty list, and every other file', async () => {
      const result = await plan([], {
        'memory/a.md': entry('verified'),
        'memory/b.md': entry('draft'),
        'docs/a.md': '# A',
      })
      expect(operations(result)).toEqual(['create docs/a.md'])
    })

    it('covers both folders of the memory type and no other', async () => {
      const result = await plan(KEPT, {
        'memory/deep/er/a.md': entry('draft'),
        '.fractary/codex/memory/pattern/a.md': entry('draft'),
        'docs/a.md': entry('draft'),
        'docs/memory/a.md': entry('draft'),
        'docs/knowledge-base/a.md': entry('draft'),
      })
      expect(operations(result)).toEqual([
        'create docs/a.md',
        'create docs/memory/a.md',
        'create docs/knowledge-base/a.md',
      ])
    })

    it('holds back an entry under a name that starts with a dot', async () => {
      const result = await plan(KEPT, {
        'memory/.hidden/a.md': entry('draft'),
        'memory/pattern/.a.md.0123456789ab.tmp': entry('draft'),
        '.fractary/codex/memory/.hidden/a.md': entry('draft'),
        'memory/.hidden/b.md': entry('verified'),
      })
      expect(operations(result)).toEqual(['create memory/.hidden/b.md'])
      expect(result.skipped.map(file => file.path)).toEqual([
        'memory/.hidden/a.md',
        'memory/pattern/.a.md.0123456789ab.tmp',
        '.fractary/codex/memory/.hidden/a.md',
      ])
    })

    it('reads only the files in those folders', async () => {
      const sourceFiles = await write(project, {
        'memory/a.md': entry('draft'),
        'docs/a.md': entry('draft'),
      })
      const { manager, readText } = manage(KEPT)
      await manager.createPlan('org', 'project', project, [], {
        direction: 'to-codex',
        sourceFiles,
      })
      expect(readText.mock.calls).toEqual([[path.join(project, 'memory/a.md')]])
    })

    it('sends a file there that is not an entry', async () => {
      const result = await plan(KEPT, {
        'memory/README.md': '# Memories\n\nstatus: draft\n',
        'memory/notes.md': '---\nstatus: draft\n---\nNo title and no ID\n',
        'memory/data.json': '{"status":"draft"}',
      })
      expect(result.totalFiles).toBe(3)
      expect(result.skipped).toEqual([])
    })

    it('reads an entry with CRLF line endings', async () => {
      const crlf = (status: string) => entry(status).replace(/\n/g, '\r\n')
      const result = await plan(KEPT, {
        'memory/a.md': crlf('draft'),
        'memory/b.md': crlf('verified'),
      })
      expect(operations(result)).toEqual(['create memory/b.md'])
    })

    it('reads an old entry that says id and type', async () => {
      const legacy = (status: string) =>
        `---\nid: MEM-TS-001\ntype: troubleshooting\nstatus: ${status}\n---\n`
      const result = await plan(KEPT, {
        'memory/a.md': legacy('draft'),
        'memory/b.md': legacy('verified'),
      })
      expect(operations(result)).toEqual(['create memory/b.md'])
    })
  })

  describe('which plans it applies to', () => {
    it('applies when the manager scans the folder itself', async () => {
      await write(project, {
        'memory/a.md': entry('draft'),
        'memory/b.md': entry('verified'),
      })
      const sent = await write(codex, { 'memory/a.md': entry('draft') })
      const result = await manage(KEPT).manager.createPlan(
        'org',
        'project',
        'memory',
        sent,
        { direction: 'to-codex' }
      )
      expect(operations(result)).toEqual([
        'delete memory/a.md',
        'create memory/b.md',
      ])
    })

    it.each([[undefined], ['bidirectional' as const]])(
      'applies when the direction is %s',
      async direction => {
        const result = await plan(
          KEPT,
          { 'memory/a.md': entry('draft') },
          {},
          { direction }
        )
        expect(result.files).toEqual([])
      }
    )

    it('does not apply to from-codex, whatever the value', async () => {
      const result = await plan(
        'nonsense',
        { 'memory/a.md': entry('draft') },
        {},
        { direction: 'from-codex' }
      )
      expect(operations(result)).toEqual(['create memory/a.md'])
    })
  })

  describe('values that are refused', () => {
    it.each([
      ['verified', '"verified" is not a list'],
      [null, 'null is not a list'],
      [{ verified: true }, '{"verified":true} is not a list'],
      [['verified', 'kept'], '"kept" is not a status'],
      [[1], '1 is not a status'],
    ])('refuses %j', async (statuses, message) => {
      await expect(plan(statuses, { 'docs/a.md': '# A' })).rejects.toThrow(
        `Invalid ${KEY}: ${message}. Expected a list of: draft, unverified, verified, deprecated`
      )
    })

    it('refuses a value that updateConfig sets', async () => {
      const { manager } = manage(KEPT)
      manager.updateConfig({
        to_codex: { include: [], memory_statuses: 'verified' as never },
      })
      await expect(
        manager.createPlan('org', 'project', project, [])
      ).rejects.toThrow(`Invalid ${KEY}`)
    })
  })

  describe('an entry that was sent before', () => {
    it('is deleted in the target when it is held back', async () => {
      const sent = entry('verified')
      const result = await plan(
        KEPT,
        {
          'memory/a.md': entry('deprecated'),
          'memory/same.md': entry('draft'),
          'memory/new.md': entry('draft'),
        },
        {
          'memory/a.md': sent,
          'memory/same.md': entry('draft'),
          'memory/absent.md': entry('draft'),
          'docs/absent.md': '# Absent',
        }
      )
      expect(result.files).toEqual([
        {
          path: 'memory/a.md',
          operation: 'delete',
          size: Buffer.byteLength(sent),
          reason: `status "deprecated" is not in ${KEY}`,
        },
        {
          path: 'memory/same.md',
          operation: 'delete',
          size: Buffer.byteLength(entry('draft')),
          reason: `status "draft" is not in ${KEY}`,
        },
      ])
      expect(result.totalFiles).toBe(2)
      expect(result.totalBytes).toBe(
        Buffer.byteLength(sent) + Buffer.byteLength(entry('draft'))
      )
      expect(result.skipped.map(file => file.path)).toEqual([
        'memory/a.md',
        'memory/same.md',
        'memory/new.md',
      ])
    })

    it('stays when the key is absent', async () => {
      const result = await plan(
        undefined,
        { 'memory/a.md': entry('draft') },
        { 'memory/a.md': entry('draft') }
      )
      expect(result.files).toEqual([])
      expect(result.skipped[0]!.reason).toBe('Files are identical')
    })

    it('stays when its status is in the list, or it is no entry', async () => {
      const files = {
        'memory/a.md': entry('verified'),
        'memory/README.md': '# Memories',
      }
      expect((await plan(KEPT, files, files)).files).toEqual([])
    })

    it('stays when a rule excludes it from sync', async () => {
      const files = { 'memory/a.md': entry('draft') }
      const result = await plan(KEPT, files, files, { exclude: ['memory/**'] })
      expect(result.files).toEqual([])
      expect(result.skipped[0]!.reason).toBe('Excluded by rule: memory/**')
    })

    it('is deleted once together with options.delete', async () => {
      const result = await plan(
        KEPT,
        { 'memory/a.md': entry('draft'), 'docs/a.md': '# A' },
        { 'memory/a.md': entry('draft'), 'memory/absent.md': entry('draft') },
        { delete: true }
      )
      expect(operations(result)).toEqual([
        'delete memory/a.md',
        'create docs/a.md',
        'delete memory/absent.md',
      ])
    })
  })

  describe('executePlan', () => {
    const local = {
      'memory/a.md': entry('draft'),
      'memory/b.md': entry('verified'),
    }
    const sent = {
      'memory/a.md': entry('verified'),
      'memory/b.md': entry('verified'),
      'memory/absent.md': entry('draft'),
      'docs/a.md': '# A',
    }

    async function execute(dryRun: boolean) {
      const result = await plan(KEPT, local, sent)
      result.source = project
      result.target = codex
      return manage(KEPT).manager.executePlan(result, { dryRun })
    }

    it('deletes that one file and nothing else', async () => {
      const result = await execute(false)
      expect(result).toMatchObject({ success: true, synced: 1, failed: 0 })
      expect(await listCodex()).toEqual([
        'docs/a.md',
        'memory/absent.md',
        'memory/b.md',
      ])
      expect(
        await fs.readFile(path.join(project, 'memory/a.md'), 'utf-8')
      ).toBe(local['memory/a.md'])
    })

    it('counts it in a dry run and changes nothing', async () => {
      const result = await execute(true)
      expect(result).toMatchObject({ success: true, synced: 1 })
      expect(await listCodex()).toEqual(Object.keys(sent).sort())
    })
  })
})
