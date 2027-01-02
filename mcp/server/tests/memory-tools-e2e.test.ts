/**
 * End-to-end test of the memory tools
 *
 * Runs the built server in its own process, so build the SDK and the server
 * before this test.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { once } from 'events'
import fs from 'fs'
import path from 'path'
import { createInterface, type Interface } from 'readline'
import { fileURLToPath } from 'url'
import { ENV, INDEX, MEMORY, createMemoryProject, entry, type MemoryProject } from './memory-project.js'

const SERVER = fileURLToPath(new URL('../dist/cli.cjs', import.meta.url))

describe('memory tools, end to end', () => {
  let project: MemoryProject
  let server: ChildProcessWithoutNullStreams | undefined
  let lines: Interface
  let stderr: string
  let nextId: number

  beforeEach(() => {
    if (!fs.existsSync(SERVER)) throw new Error(`Build the MCP server first: ${SERVER} does not exist`)
    project = createMemoryProject()
    stderr = ''
    nextId = 1
    server = spawn(process.execPath, [SERVER], { cwd: project.root, env: ENV, stdio: 'pipe' })
    server.stderr.on('data', (chunk) => { stderr += chunk })
    lines = createInterface({ input: server.stdout })
  })

  afterEach(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit')
      server.kill('SIGKILL')
      await exited
    }
    server = undefined
    project?.remove()
  })

  /** Send one request and return the result of its response */
  async function request(method: string, params: object = {}) {
    const child = server!
    const id = nextId++
    const response = new Promise<string>((resolve, reject) => {
      const onExit = () => reject(new Error(`The server ended before it answered ${method}: ${stderr}`))
      child.once('exit', onExit)
      lines.once('line', (line) => {
        child.off('exit', onExit)
        resolve(line)
      })
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')

    const message = JSON.parse(await response)
    expect(message).toEqual({ jsonrpc: '2.0', id, result: expect.anything() })
    return message.result
  }

  const call = (name: string, args?: object) => request('tools/call', { name, arguments: args })

  async function callJson(name: string, args?: object) {
    const result = await call(name, args)
    expect(result.isError, result.content[0].text).toBe(false)
    return JSON.parse(result.content[0].text)
  }

  const ids = (result: { entries: Array<{ id: string }> }) => result.entries.map((e) => e.id)

  it('should list the tools and answer calls at a commit, and write nothing', async () => {
    project.write(`${MEMORY}/a.md`, entry('MEM-A', 'Edited title', 'draft', 'Edited body'))
    const before = project.snapshot()

    expect((await request('initialize')).serverInfo.name).toBe('fractary-codex')
    const { tools } = await request('tools/list')
    expect(tools.map((t: { name: string }) => t.name)).toEqual(
      expect.arrayContaining(['codex_memory_list', 'codex_memory_show', 'codex_memory_search'])
    )

    const listed = await callJson('codex_memory_list', { at: 'HEAD' })
    expect(listed).toMatchObject({ commit: project.commit, total: 2 })
    expect(ids(listed)).toEqual(['MEM-A', 'MEM-B'])

    const shown = await callJson('codex_memory_show', { id: 'MEM-A', at: 'HEAD' })
    expect(shown.entries).toMatchObject([{ id: 'MEM-A', body: '\nCommitted body\n' }])

    const found = await callJson('codex_memory_search', { text: 'clean', at: 'HEAD' })
    expect(ids(found)).toEqual(['MEM-A', 'MEM-B'])
    // 10 for verified, 10 for local, 5 for the title
    expect(found.entries[0].score).toBe(25)
    expect(found.entries[0]).not.toHaveProperty('body')

    expect(project.snapshot()).toEqual(before)
  })

  it('should read the project in its working directory, and write only the index file', async () => {
    const before = project.snapshot()

    expect(ids(await callJson('codex_memory_list'))).toEqual(['MEM-A', 'MEM-B', 'MEM-S'])
    expect(ids(await callJson('codex_memory_show', { id: 'MEM-S' }))).toEqual(['MEM-S'])
    expect(ids(await callJson('codex_memory_search', { status: ['draft'] }))).toEqual(['MEM-B'])

    const { [INDEX]: index, ...others } = project.snapshot()
    expect(index).toBeDefined()
    expect(others).toEqual(before)
  })

  it('should return tool errors, and answer the next call', async () => {
    expect(await call('codex_memory_show', { id: 'MEM-X' })).toEqual({
      content: [{ type: 'text', text: 'No memory entry has the ID MEM-X' }],
      isError: true,
    })
    expect(await call('codex_memory_list', { limit: '5' })).toMatchObject({ isError: true })
    expect((await callJson('codex_memory_list')).total).toBe(3)
  })
})
