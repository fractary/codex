import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { CodexClient } from '@fractary/codex'
import {
  CODEX_TOOLS,
  handleMemoryList,
  handleMemorySearch,
  handleMemoryShow,
  handleToolCall,
  type ToolHandlerContext,
} from '../src/tools.js'
import { createMcpServer } from '../src/server.js'
import type { ToolResult } from '../src/types.js'
import { INDEX, MEMORY, SYNCED, createMemoryProject, entry, type MemoryProject } from './memory-project.js'

const LIST = 'codex_memory_list'
const SHOW = 'codex_memory_show'
const SEARCH = 'codex_memory_search'

describe('Memory tools', () => {
  let project: MemoryProject
  let context: ToolHandlerContext

  beforeEach(() => {
    project = createMemoryProject()
    // The memory tools do not use the client
    context = { client: {} as CodexClient, projectRoot: project.root }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    project.remove()
  })

  function parse(result: ToolResult) {
    const text = result.content[0]?.text ?? ''
    expect(result, text).toEqual({ content: [{ type: 'text', text }], isError: false })
    const parsed = JSON.parse(text)
    expect(text).toBe(JSON.stringify(parsed, null, 2))
    expect(Object.keys(parsed)).toEqual(['commit', 'total', 'entries'])
    return parsed
  }

  // Arguments are untyped here, because a client can send anything
  const call = (name: string, args?: unknown) =>
    handleToolCall(name, args as Record<string, unknown>, context)

  const callJson = async (name: string, args: unknown = {}) => parse(await call(name, args))

  async function expectError(name: string, args: unknown, message: string | RegExp) {
    const result = await call(name, args)
    const text = result.content[0]?.text
    expect(result).toEqual({ content: [{ type: 'text', text }], isError: true })
    if (typeof message === 'string') expect(text).toBe(message)
    else expect(text).toMatch(message)
    expect(text).not.toMatch(/^\s+at /m)
  }

  const ids = (result: { entries: Array<{ id: string }> }) => result.entries.map((e) => e.id)

  describe('schemas', () => {
    const schemaOf = (name: string) => CODEX_TOOLS.find((t) => t.name === name)!.inputSchema

    it('should name the arguments of each tool', () => {
      expect(Object.keys(schemaOf(LIST).properties)).toEqual(['type', 'status', 'limit', 'at'])
      expect(schemaOf(LIST).required).toBeUndefined()
      expect(Object.keys(schemaOf(SHOW).properties)).toEqual(['id', 'at'])
      expect(schemaOf(SHOW).required).toEqual(['id'])
      expect(Object.keys(schemaOf(SEARCH).properties)).toEqual([
        'text', 'type', 'category', 'phase', 'agent', 'tags', 'status', 'limit', 'at', 'includeBody',
      ])
      expect(schemaOf(SEARCH).required).toBeUndefined()
    })

    it('should list only types and statuses that the SDK accepts', async () => {
      const { type, status } = schemaOf(LIST).properties as {
        type: { enum: string[] }
        status: { items: { enum: string[] } }
      }
      expect(type.enum).toHaveLength(6)
      expect(status.items.enum).toEqual(['draft', 'unverified', 'verified', 'deprecated'])
      for (const value of type.enum) await callJson(LIST, { type: value })
      await callJson(LIST, { status: status.items.enum })
    })
  })

  describe('handleMemoryList', () => {
    it('should list the working tree by ID, without bodies', async () => {
      const result = parse(await handleMemoryList({}, context))

      expect(result.commit).toBeNull()
      expect(result.total).toBe(3)
      expect(ids(result)).toEqual(['MEM-A', 'MEM-B', 'MEM-S'])
      expect(result.entries[0]).toEqual({
        id: 'MEM-A',
        path: `${MEMORY}/a.md`,
        hash: project.git('rev-parse', `HEAD:${MEMORY}/a.md`),
        source: 'local',
        frontmatter: {
          memory_id: 'MEM-A', title: 'Clean output', memory_type: 'troubleshooting',
          status: 'verified', tags: ['build'],
        },
      })
      expect(result.entries[2]).toMatchObject({ path: `${SYNCED}/s.md`, source: 'testorg/other' })
      for (const item of result.entries) {
        expect(Object.keys(item)).toEqual(['id', 'path', 'hash', 'source', 'frontmatter'])
      }
    })

    it('should pass each filter and the limit on', async () => {
      project.write(`${MEMORY}/p.md`, '---\nmemory_id: MEM-P\nmemory_type: pattern\nstatus: deprecated\n---\n')

      expect(ids(await callJson(LIST, { type: 'pattern' }))).toEqual(['MEM-P'])
      expect(ids(await callJson(LIST, { status: ['verified', 'unverified'] }))).toEqual(['MEM-A', 'MEM-S'])
      expect(await callJson(LIST, { limit: 1 })).toMatchObject({ total: 4, entries: [{ id: 'MEM-A' }] })
      expect(await callJson(LIST, { limit: 0 })).toEqual({ commit: null, total: 4, entries: [] })
      expect(await callJson(LIST, { status: [] })).toEqual({ commit: null, total: 0, entries: [] })
    })

    it('should have no default limit', async () => {
      for (let i = 0; i < 25; i++) {
        project.write(`${MEMORY}/n${i}.md`, entry(`MEM-N${i}`, 'Many', 'draft', 'Body'))
      }

      expect((await callJson(LIST)).entries).toHaveLength(28)
      const found = await callJson(SEARCH)
      expect(found.total).toBe(28)
      expect(found.entries).toHaveLength(20)
    })

    it('should take a call with no arguments', async () => {
      expect(parse(await call(LIST)).total).toBe(3)
      expect(parse(await call(SEARCH)).total).toBe(3)
    })
  })

  describe('handleMemoryShow', () => {
    it('should show one entry with its body', async () => {
      const result = parse(await handleMemoryShow({ id: 'MEM-A' }, context))

      expect(result).toMatchObject({ commit: null, total: 1, entries: [{ id: 'MEM-A', body: '\nCommitted body\n' }] })
      expect(Object.keys(result.entries[0])).toEqual(['id', 'path', 'hash', 'source', 'frontmatter', 'body'])
    })

    it('should return every file that has the ID', async () => {
      project.write(`${MEMORY}/a2.md`, entry('MEM-A', 'Same ID', 'draft', 'Other body'))

      const result = await callJson(SHOW, { id: 'MEM-A' })

      expect(result.total).toBe(2)
      expect(result.entries.map((e: { path: string }) => e.path)).toEqual([`${MEMORY}/a.md`, `${MEMORY}/a2.md`])
    })

    it('should return an error for an unknown ID', async () => {
      await expectError(SHOW, { id: 'MEM-X' }, 'No memory entry has the ID MEM-X')
      await expectError(SHOW, { id: 'MEM-X', at: 'HEAD' }, 'No memory entry has the ID MEM-X')
    })

    it('should return an error for a missing, empty or wrong-typed ID', async () => {
      for (const args of [undefined, {}, { id: '' }, { id: 5 }, { id: null }, { id: ['MEM-A'] }]) {
        await expectError(SHOW, args, 'An ID is required: "id" must be a non-empty string')
      }
    })
  })

  describe('handleMemorySearch', () => {
    it('should order by score and not leave out entries that do not match the text', async () => {
      const result = parse(await handleMemorySearch({ text: 'stale', at: 'HEAD' }, context))

      // 10 for verified and 10 for local, then 10 for local and 5 for the title
      expect(result.entries.map(({ id, score }: { id: string; score: number }) => [id, score])).toEqual([
        ['MEM-A', 20],
        ['MEM-B', 15],
      ])
    })

    it('should pass the text on', async () => {
      const scoreOf = async (args: object) =>
        (await callJson(SEARCH, args)).entries.find((e: { id: string }) => e.id === 'MEM-B').score

      expect(await scoreOf({ text: 'stale' })).toBe((await scoreOf({})) + 5)
    })

    it('should return the body only with includeBody: true', async () => {
      const keys = ['id', 'path', 'hash', 'source', 'frontmatter']
      for (const args of [{}, { includeBody: false }]) {
        const result = await callJson(SEARCH, args)
        expect(result.entries).toHaveLength(3)
        for (const item of result.entries) expect(Object.keys(item)).toEqual([...keys, 'score'])
      }

      const { entries } = await callJson(SEARCH, { includeBody: true })
      for (const item of entries) expect(Object.keys(item)).toEqual([...keys, 'body', 'score'])
      expect(entries[0]).toMatchObject({ id: 'MEM-A', body: '\nCommitted body\n' })
    })

    it('should pass each filter and the limit on', async () => {
      project.write(
        `${MEMORY}/f.md`,
        '---\nmemory_id: MEM-F\nmemory_type: pattern\ncategory: cat\nphases: [ph]\nagents: [ag]\ntags: [t1]\n' +
          'status: deprecated\n---\n'
      )

      for (const filter of [
        { type: 'pattern' },
        { category: 'cat' },
        { phase: 'ph' },
        { agent: 'ag' },
        { tags: ['t0', 't1'] },
        { status: ['deprecated'] },
      ]) {
        expect(ids(await callJson(SEARCH, filter)), JSON.stringify(filter)).toEqual(['MEM-F'])
      }
      expect(await callJson(SEARCH, { limit: 1 })).toMatchObject({ total: 4, entries: [{ id: 'MEM-A' }] })
      expect(await callJson(SEARCH, { limit: 0 })).toEqual({ commit: null, total: 4, entries: [] })
    })
  })

  describe('at a commit', () => {
    it('should read the committed state, without synced entries', async () => {
      project.write(`${MEMORY}/a.md`, entry('MEM-A', 'Edited title', 'draft', 'Edited body'))
      project.write(`${MEMORY}/new.md`, entry('MEM-NEW', 'Not committed', 'draft', 'Body'))
      const committed = {
        id: 'MEM-A',
        hash: project.git('rev-parse', `HEAD:${MEMORY}/a.md`),
        frontmatter: { title: 'Clean output', status: 'verified' },
      }

      const listed = await callJson(LIST, { at: 'HEAD' })
      expect(listed).toMatchObject({ commit: project.commit, total: 2, entries: [committed, { id: 'MEM-B' }] })

      const shown = await callJson(SHOW, { id: 'MEM-A', at: 'main' })
      expect(shown).toMatchObject({ commit: project.commit, entries: [{ ...committed, body: '\nCommitted body\n' }] })

      const found = await callJson(SEARCH, { at: project.commit, includeBody: true })
      expect(found).toMatchObject({ commit: project.commit, total: 2 })
      expect(found.entries[0]).toMatchObject({ ...committed, body: '\nCommitted body\n' })

      await expectError(SHOW, { id: 'MEM-S', at: 'HEAD' }, 'No memory entry has the ID MEM-S')
      expect(await callJson(SHOW, { id: 'MEM-A' })).toMatchObject({
        commit: null,
        entries: [{ frontmatter: { title: 'Edited title' }, body: '\nEdited body\n' }],
      })
      expect((await callJson(SHOW, { id: 'MEM-S' })).total).toBe(1)
    })

    it('should write nothing', async () => {
      project.write(`${MEMORY}/a.md`, entry('MEM-A', 'Edited title', 'draft', 'Edited body'))
      const before = project.snapshot()

      await callJson(LIST, { at: 'HEAD' })
      await callJson(SHOW, { id: 'MEM-A', at: 'HEAD' })
      await callJson(SEARCH, { text: 'clean', at: 'HEAD', includeBody: true })

      expect(project.snapshot()).toEqual(before)
      expect(fs.existsSync(path.join(project.root, INDEX))).toBe(false)
    })
  })

  it.each([
    [LIST, {}],
    [SHOW, { id: 'MEM-A' }],
    [SEARCH, { text: 'clean' }],
  ])('%s should write only the index file without a commit', async (name, args) => {
    const before = project.snapshot()

    await callJson(name, args)

    const { [INDEX]: index, ...others } = project.snapshot()
    expect(index).toBeDefined()
    expect(others).toEqual(before)
  })

  describe('errors', () => {
    it.each([
      [LIST, { type: 5 }, 'Invalid type: 5. Expected a string'],
      [LIST, { status: 'draft' }, 'Invalid status: "draft". Expected a list of strings'],
      [LIST, { status: [1] }, 'Invalid status: [1]. Expected a list of strings'],
      [LIST, { status: null }, 'Invalid status: null. Expected a list of strings'],
      [LIST, { limit: '5' }, 'Invalid limit: "5". Expected an integer of 0 or more'],
      [LIST, { at: 5 }, 'A commit is required: "at" must be a non-empty string'],
      [LIST, { at: '' }, 'A commit is required: "at" must be a non-empty string'],
      [SHOW, { id: 'MEM-A', at: ['HEAD'] }, 'A commit is required: "at" must be a non-empty string'],
      [SEARCH, { text: 5 }, 'Invalid text: 5. Expected a string'],
      [SEARCH, { type: ['pattern'] }, 'Invalid type: ["pattern"]. Expected a string'],
      [SEARCH, { category: false }, 'Invalid category: false. Expected a string'],
      [SEARCH, { phase: {} }, 'Invalid phase: {}. Expected a string'],
      [SEARCH, { agent: 0 }, 'Invalid agent: 0. Expected a string'],
      [SEARCH, { tags: 'build' }, 'Invalid tags: "build". Expected a list of strings'],
      [SEARCH, { tags: ['build', 1] }, 'Invalid tags: ["build",1]. Expected a list of strings'],
      [SEARCH, { status: 'draft' }, 'Invalid status: "draft". Expected a list of strings'],
      [SEARCH, { limit: '5' }, 'Invalid limit: "5". Expected an integer of 0 or more'],
      [SEARCH, { limit: null }, 'Invalid limit: null. Expected an integer of 0 or more'],
      [SEARCH, { includeBody: 'yes' }, 'Invalid includeBody: "yes". Expected true or false'],
      [SEARCH, { includeBody: 1 }, 'Invalid includeBody: 1. Expected true or false'],
      [LIST, null, 'Arguments must be an object'],
      [SHOW, 'MEM-A', 'Arguments must be an object'],
      [SEARCH, [], 'Arguments must be an object'],
    ])('%s should refuse %j', async (name, args, message) => {
      await expectError(name, args, message)
    })

    it.each([LIST, SEARCH])('%s should refuse a value that does not exist', async (name) => {
      await expectError(
        name,
        { status: ['verified', 'kept'] },
        'Invalid status: "kept". Expected one of: draft, unverified, verified, deprecated'
      )
      await expectError(name, { type: 'patterns' }, /^Invalid memory type: "patterns"\. Expected one of: troubleshooting, /)
      await expectError(name, { limit: -1 }, 'Invalid limit: -1. Expected an integer of 0 or more')
      await expectError(name, { limit: 1.5 }, 'Invalid limit: 1.5. Expected an integer of 0 or more')
    })

    it.each([
      [LIST, {}],
      [SHOW, { id: 'MEM-A' }],
      [SEARCH, {}],
    ])('%s should refuse a commit that cannot be read', async (name, args) => {
      await expectError(name, { ...args, at: 'unknown' }, 'Not a commit: unknown')

      fs.rmSync(path.join(project.root, '.git'), { recursive: true, force: true })
      await expectError(name, { ...args, at: 'HEAD' }, /^Not a git repository: /)
      await callJson(name, args)
    })

    it('should ignore arguments that the tool does not have', async () => {
      expect((await callJson(LIST, { text: 5, other: true })).total).toBe(3)
    })
  })

  describe('project root', () => {
    it('should be the current directory when none is given', async () => {
      vi.spyOn(process, 'cwd').mockReturnValue(project.root)

      expect(parse(await handleMemoryList({}, { client: context.client })).total).toBe(3)
      const server = createMcpServer({ client: context.client })
      expect(parse(await server.callTool(LIST, {})).total).toBe(3)
    })

    it('should be taken from the server configuration', async () => {
      const server = createMcpServer({ client: context.client, projectRoot: project.root })

      expect(parse(await server.callTool(SHOW, { id: 'MEM-A' })).total).toBe(1)
    })
  })
})
