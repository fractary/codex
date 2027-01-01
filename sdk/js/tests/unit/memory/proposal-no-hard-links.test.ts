// This file replaces linkSync of the module fs, and nothing else of it. It is
// the only test file that replaces a module of Node: a file system without hard
// links cannot be had on every machine. Keep such tests in this file.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { MemoryWriter } from '../../../src/memory/writer.js'
import type { MemoryWriteOptions } from '../../../src/memory/types.js'

const { linkSync } = vi.hoisted(() => ({
  linkSync: vi.fn<(existing: string, added: string) => void>(),
}))

// The default export is replaced too, for code that imports it
vi.mock('fs', async importOriginal => {
  const original = await importOriginal<typeof import('fs')>()
  return {
    ...original,
    linkSync,
    default: { ...original, linkSync },
  }
})

const ID = 'MEM-TS-hac279c01a7-build-fails-on-missing-module'
const NO_HARD_LINKS = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']

const OPTIONS: MemoryWriteOptions = {
  memory_type: 'troubleshooting',
  title: 'Build fails on missing module',
  description: 'The build stops early',
  body: '## Problem\n\nThe build stops.',
  frontmatter: {},
  proposal: {
    origin: {
      writer: 'run-writer',
      run_id: 'run-2f9c',
      step_id: 'build:test',
    },
  },
}

const TEXT = [
  '---',
  'title: Build fails on missing module',
  'description: The build stops early',
  'memory_type: troubleshooting',
  `memory_id: ${ID}`,
  'status: draft',
  'created: 2024-03-05',
  'origin_writer: run-writer',
  'origin_run_id: run-2f9c',
  'origin_step_id: "build:test"',
  '---',
  '',
  '## Problem',
  '',
  'The build stops.',
  '',
].join('\n')

describe('memory/writer proposals when a hard link fails', () => {
  let root: string
  let folder: string
  let file: string
  let writer: MemoryWriter

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-links-'))
    folder = path.join(root, '.fractary/codex/memory/troubleshooting')
    file = path.join(folder, `${ID}.md`)
    writer = new MemoryWriter(root)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2024-03-05T10:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    linkSync.mockReset()
    fs.rmSync(root, { recursive: true, force: true })
  })

  // Make each link fail, after a look at the folder as it is at that moment
  function failLinks(code: string, look: () => void = () => {}): void {
    linkSync.mockImplementation(() => {
      look()
      throw Object.assign(new Error(`${code}: link`), { code })
    })
  }

  const written = { memory_id: ID, file_path: '', deduplicated: false }
  const repeated = { ...written, deduplicated: true, existing_id: ID }

  it('should link a whole temporary file in the same folder', () => {
    failLinks('EIO', () => {
      const [temporary, added] = linkSync.mock.calls[0]!
      expect(added).toBe(file)
      expect(path.dirname(temporary)).toBe(folder)
      expect(fs.readdirSync(folder)).toEqual([path.basename(temporary)])
      const [start, random] = path.basename(temporary).split('.md.')
      expect(start).toBe(`.${ID}`)
      expect(random).toMatch(/^[0-9a-f]{12}\.tmp$/)
      expect(fs.readFileSync(temporary, 'utf-8')).toBe(TEXT)
    })
    // The error of the link, and not one of the checks above
    expect(() => writer.write(OPTIONS)).toThrow('EIO: link')
  })

  describe.each(NO_HARD_LINKS)('with %s', code => {
    it('should write the whole file once', () => {
      failLinks(code)
      expect(writer.write(OPTIONS)).toEqual({ ...written, file_path: file })
      expect(linkSync).toHaveBeenCalledTimes(1)
      expect(fs.readFileSync(file, 'utf-8')).toBe(TEXT)
      expect(fs.readdirSync(folder)).toEqual([`${ID}.md`])

      expect(writer.write(OPTIONS)).toEqual({ ...repeated, file_path: file })
      expect(linkSync).toHaveBeenCalledTimes(1)
      expect(fs.readFileSync(file, 'utf-8')).toBe(TEXT)
      expect(fs.readdirSync(folder)).toEqual([`${ID}.md`])
    })

    it('should not write over a file that appears after the check', () => {
      failLinks(code, () => fs.writeFileSync(file, 'Of another process\n'))
      expect(writer.write(OPTIONS)).toEqual({ ...repeated, file_path: file })
      expect(linkSync).toHaveBeenCalledTimes(1)
      expect(fs.readFileSync(file, 'utf-8')).toBe('Of another process\n')
      expect(fs.readdirSync(folder)).toEqual([`${ID}.md`])
    })
  })

  it.each(['EACCES', 'EIO'])('should throw the error %s', code => {
    failLinks(code)
    expect(() => writer.write(OPTIONS)).toThrow(`${code}: link`)
    expect(linkSync).toHaveBeenCalledTimes(1)
    expect(fs.readdirSync(folder)).toEqual([])
  })
})
