import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { createLocalStorage } from '../../../src/storage/local.js'
import { createSyncManager } from '../../../src/sync/manager.js'
import type { FileSyncStatus } from '../../../src/sync/types.js'

const FIRST = 'a'.repeat(40)
const SECOND = 'b'.repeat(40)

const file = (
  name: string,
  operation: FileSyncStatus['operation'] = 'create'
): FileSyncStatus => ({ path: name, operation, size: 3, hash: `hash-${name}` })

describe('updateManifest', () => {
  let root: string
  const manifestPath = 'cache/sync-manifest.json'

  const manage = () =>
    createSyncManager({
      localStorage: createLocalStorage({ baseDir: root }),
      manifestPath,
    })
  const readText = () => fs.readFile(path.join(root, manifestPath), 'utf-8')
  const read = async () => JSON.parse(await readText())

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'sync-manifest-'))
    vi.useFakeTimers({ toFake: ['Date'], now: 1000 })
  })

  afterEach(async () => {
    vi.useRealTimers()
    await fs.rm(root, { recursive: true, force: true })
  })

  describe('without options', () => {
    it('writes the same text as before the options existed', async () => {
      await manage().updateManifest('org', 'project', [
        file('a.md'),
        { path: 'b.md', operation: 'update' },
        file('c.md', 'skip'),
      ])

      expect(await readText()).toBe(`{
  "version": 1,
  "org": "org",
  "project": "project",
  "lastSync": 1000,
  "entries": {
    "a.md": {
      "path": "a.md",
      "hash": "hash-a.md",
      "size": 3,
      "syncedAt": 1000,
      "source": "local"
    },
    "b.md": {
      "path": "b.md",
      "hash": "",
      "size": 0,
      "syncedAt": 1000,
      "source": "local"
    }
  }
}`)
    })

    it('leaves the commit of the last pull', async () => {
      await manage().updateManifest('org', 'project', [file('a.md')], {
        source: 'remote',
        codexCommit: FIRST,
      })
      await manage().updateManifest('org', 'project', [file('b.md')])

      const manifest = await read()
      expect(manifest.codexCommit).toBe(FIRST)
      expect(manifest.entries['a.md'].codexCommit).toBe(FIRST)
      expect(manifest.entries['b.md']).not.toHaveProperty('codexCommit')
    })
  })

  describe('for a pull', () => {
    const pull = (files: FileSyncStatus[], codexCommit?: string) =>
      manage().updateManifest('org', 'project', files, {
        source: 'remote',
        codexCommit,
      })

    it('records the source and the commit', async () => {
      await pull([file('a.md')], FIRST)

      expect(await read()).toEqual({
        version: 1,
        org: 'org',
        project: 'project',
        lastSync: 1000,
        codexCommit: FIRST,
        entries: {
          'a.md': {
            path: 'a.md',
            hash: 'hash-a.md',
            size: 3,
            syncedAt: 1000,
            source: 'remote',
            codexCommit: FIRST,
          },
        },
      })
    })

    it('updates the entries it holds and leaves the others', async () => {
      await pull([file('a.md'), file('b.md'), file('c.md')], FIRST)
      const before = await read()

      vi.setSystemTime(2000)
      await pull([file('a.md', 'update'), file('c.md', 'delete')], SECOND)

      const manifest = await read()
      expect(manifest.codexCommit).toBe(SECOND)
      expect(manifest.lastSync).toBe(2000)
      expect(Object.keys(manifest.entries)).toEqual(['a.md', 'b.md'])
      expect(manifest.entries['a.md']).toMatchObject({
        codexCommit: SECOND,
        syncedAt: 2000,
      })
      expect(manifest.entries['b.md']).toEqual(before.entries['b.md'])
    })

    it('names no commit when the commit is not known', async () => {
      await pull([file('a.md'), file('b.md')], FIRST)
      await pull([file('a.md')])

      const manifest = await read()
      expect(manifest).not.toHaveProperty('codexCommit')
      expect(manifest.entries['a.md'].source).toBe('remote')
      expect(manifest.entries['a.md']).not.toHaveProperty('codexCommit')
      expect(manifest.entries['b.md'].codexCommit).toBe(FIRST)
    })

    it('updates a manifest without the new fields', async () => {
      const old = {
        version: 1,
        org: 'org',
        project: 'project',
        lastSync: 5,
        entries: {
          'old.md': {
            path: 'old.md',
            hash: 'h',
            size: 1,
            syncedAt: 5,
            source: 'local',
          },
        },
      }
      await fs.mkdir(path.join(root, 'cache'))
      await fs.writeFile(path.join(root, manifestPath), JSON.stringify(old))
      expect(await manage().loadManifest()).toEqual(old)

      await pull([file('a.md')], FIRST)

      const manifest = await read()
      expect(manifest.version).toBe(1)
      expect(manifest.codexCommit).toBe(FIRST)
      expect(manifest.entries['old.md']).toEqual(old.entries['old.md'])
      expect(manifest.entries['a.md'].codexCommit).toBe(FIRST)
    })

    it.each([
      ['other', 'project'],
      ['org', 'other'],
    ])('starts again for %s/%s', async (org, project) => {
      await pull([file('a.md')], FIRST)
      await manage().updateManifest(org, project, [file('b.md')], {
        source: 'remote',
        codexCommit: SECOND,
      })

      const manifest = await read()
      expect(manifest).toMatchObject({ org, project, codexCommit: SECOND })
      expect(Object.keys(manifest.entries)).toEqual(['b.md'])
    })
  })
})
