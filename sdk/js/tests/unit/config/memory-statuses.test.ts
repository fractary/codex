import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import yaml from 'js-yaml'
import {
  ConfigManager,
  mergeUnifiedConfigs,
  type UnifiedConfig,
} from '../../../src/core/config/manager.js'
import { readCodexConfig } from '../../../src/core/yaml/index.js'

describe('sync.to_codex.memory_statuses in the config file', () => {
  let root: string
  let configPath: string

  const configWith = (memory_statuses?: unknown): UnifiedConfig =>
    ({
      codex: {
        schema_version: '2.0',
        organization: 'org',
        project: 'project',
        codex_repo: 'codex.org.com',
        sync: {
          to_codex: {
            include: ['memory/**'],
            ...(memory_statuses === undefined ? {} : { memory_statuses }),
          },
          from_codex: { include: ['codex://org/codex.org.com/docs/**'] },
        },
      },
    }) as UnifiedConfig

  const writeConfig = (config: UnifiedConfig) =>
    fs.writeFile(configPath, yaml.dump(config))

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-statuses-config-'))
    configPath = path.join(root, '.fractary', 'config.yaml')
    await fs.mkdir(path.dirname(configPath))
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it.each([[['unverified', 'verified']], [[]]])(
    'reaches the caller of readCodexConfig as %j',
    async statuses => {
      await writeConfig(configWith(statuses))
      const config = await readCodexConfig(configPath)
      expect(config.sync?.to_codex?.memory_statuses).toEqual(statuses)
    }
  )

  describe('validateCodexConfig', () => {
    it.each([[undefined], [['unverified', 'verified']], [[]]])(
      'finds no error for %j',
      async statuses => {
        await writeConfig(configWith(statuses))
        const result = await new ConfigManager(root).validateCodexConfig()
        expect(result.errors).toEqual([])
      }
    )

    it.each([
      ['verified', '"verified" is not a list'],
      [null, 'null is not a list'],
      [['kept'], '"kept" is not a status'],
    ])('reports %j as an error', async (statuses, message) => {
      await writeConfig(configWith(statuses))
      const result = await new ConfigManager(root).validateCodexConfig()
      expect(result.valid).toBe(false)
      expect(result.errors).toHaveLength(1)
      expect(result.errors[0]).toMatchObject({
        field: 'codex.sync.to_codex.memory_statuses',
        message: expect.stringContaining(message),
      })
      expect(result.errors[0]!.message).toContain(
        'Expected a list of: draft, unverified, verified, deprecated'
      )
    })
  })

  describe('a new sync preset', () => {
    it.each([[['verified']], [[]]])('keeps %j', async statuses => {
      await writeConfig(configWith(statuses))
      await new ConfigManager(root).updateCodexSection({
        syncPreset: 'minimal',
        skipMcp: true,
      })
      const config = await readCodexConfig(configPath)
      expect(config.sync?.to_codex).toEqual({
        include: ['docs/**', 'README.md'],
        memory_statuses: statuses,
      })
    })

    it('adds no key when there was none', async () => {
      await writeConfig(configWith())
      await new ConfigManager(root).updateCodexSection({
        syncPreset: 'minimal',
        skipMcp: true,
      })
      const config = await readCodexConfig(configPath)
      expect(config.sync?.to_codex).not.toHaveProperty('memory_statuses')
    })
  })

  describe('mergeUnifiedConfigs', () => {
    const statusesOf = (config: UnifiedConfig) =>
      config.codex?.sync?.to_codex.memory_statuses

    it('keeps the list when the update names none', () => {
      const merged = mergeUnifiedConfigs(configWith(['verified']), configWith())
      expect(statusesOf(merged)).toEqual(['verified'])
    })

    it('takes the list of the update when it names one', () => {
      const merged = mergeUnifiedConfigs(
        configWith(['verified']),
        configWith([])
      )
      expect(statusesOf(merged)).toEqual([])
    })
  })
})
