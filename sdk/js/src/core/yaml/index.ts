/**
 * YAML Configuration Utilities
 *
 * Provides functions for reading and parsing YAML configuration files,
 * with support for the unified config format.
 */

import * as fs from 'fs/promises'
import * as yaml from 'js-yaml'
import { expandEnvVarsInConfig, type ExpandEnvOptions } from '../env/index.js'
import type { MemoryStatus } from '../../memory/types.js'

/**
 * Storage provider type
 */
export type StorageProviderType = 'local' | 'github' | 'http' | 's3'

/**
 * Local filesystem storage configuration
 */
export interface LocalStorageConfig {
  type: 'local'
  basePath: string
  followSymlinks?: boolean
  priority?: number
}

/**
 * GitHub storage configuration
 */
export interface GitHubStorageConfig {
  type: 'github'
  token?: string
  apiBaseUrl?: string
  rawBaseUrl?: string
  branch?: string
  priority?: number
}

/**
 * HTTP storage configuration
 */
export interface HttpStorageConfig {
  type: 'http'
  baseUrl: string
  headers?: Record<string, string>
  timeout?: number
  priority?: number
}

/**
 * S3 storage configuration
 */
export interface S3StorageConfig {
  type: 's3'
  bucket: string
  region?: string
  accessKeyId?: string
  secretAccessKey?: string
  priority?: number
}

/**
 * Union type for all storage providers
 */
export type StorageProviderConfig =
  | LocalStorageConfig
  | GitHubStorageConfig
  | HttpStorageConfig
  | S3StorageConfig

/**
 * Cache configuration
 *
 * Note: Both `directory` and `cacheDir` are supported for backward compatibility.
 * - `cacheDir` is the preferred field name (matches CLI and top-level config)
 * - `directory` is the legacy field name (used in older cache-specific configs)
 * When both are present, `cacheDir` takes precedence.
 */
export interface CacheConfig {
  /** @deprecated Use cacheDir instead. Legacy field for backward compatibility. */
  directory?: string
  /** Directory for storing cache files (preferred) */
  cacheDir?: string
  /** Default TTL in seconds for cached entries */
  defaultTtl?: number
  /** Maximum total size of cache in bytes */
  maxSize?: number
  /** Maximum number of entries in memory cache */
  maxMemoryEntries?: number
  /** Maximum size of memory cache in bytes */
  maxMemorySize?: number
  /** Whether to persist cache to disk */
  enablePersistence?: boolean
}

/**
 * Custom artifact type definition
 */
export interface CustomTypeConfig {
  description?: string
  patterns?: string[]
  defaultTtl?: number
  archiveAfterDays?: number | null
  archiveStorage?: 'local' | 'cloud' | 'drive' | null
}

/**
 * Types configuration
 */
export interface TypesConfig {
  custom?: Record<string, CustomTypeConfig>
}

/**
 * Permission level
 */
export type PermissionLevel = 'none' | 'read' | 'write' | 'admin'

/**
 * Permission rule
 */
export interface PermissionRule {
  pattern: string
  permission: PermissionLevel
  users?: string[]
}

/**
 * Permissions configuration
 */
export interface PermissionsConfig {
  default?: PermissionLevel
  rules?: PermissionRule[]
}

/**
 * Directional sync configuration
 */
export interface DirectionalSyncConfig {
  include: string[]
  exclude?: string[]
  /**
   * Statuses of the memory entries that are sent. Read for to_codex only.
   * Without it every entry is sent, and with an empty list none is.
   */
  memory_statuses?: MemoryStatus[]
}

/**
 * Sync rule
 */
export interface SyncRule {
  pattern: string
  direction?: 'to-codex' | 'from-codex' | 'bidirectional'
}

/**
 * Sync configuration
 */
export interface SyncConfig {
  bidirectional?: boolean
  conflictResolution?: 'prompt' | 'local' | 'remote' | 'newest' | 'skip'
  exclude?: string[]
  rules?: SyncRule[]
  to_codex?: DirectionalSyncConfig
  from_codex?: DirectionalSyncConfig
  default_to_codex?: string[]
  default_from_codex?: string[]
  environments?: Record<string, string>
}

/**
 * MCP server configuration
 */
export interface McpConfig {
  enabled?: boolean
  port?: number
}

/**
 * Project archive configuration
 */
export interface ProjectArchiveConfig {
  /** S3 bucket for archived files */
  bucket?: string
  /** S3 prefix/path for archived files */
  prefix?: string
  /** Storage class (STANDARD, GLACIER, etc.) */
  storageClass?: string
}

/**
 * Archive configuration
 *
 * Configures S3-based archival for project artifacts.
 */
export interface ArchiveConfig {
  /** Per-project archive settings */
  projects?: Record<string, ProjectArchiveConfig>
}

/**
 * File plugin configuration
 */
export interface FileConfig {
  sources?: Array<{
    name: string
    path: string
    type?: string
  }>
}

/**
 * Codex YAML configuration (unified format)
 *
 * This is the format for the codex: section in .fractary/config.yaml
 */
export interface CodexYamlConfig {
  organization: string
  project?: string
  codex_repo?: string
  cacheDir?: string
  cache?: CacheConfig
  storage?: StorageProviderConfig[]
  types?: TypesConfig
  permissions?: PermissionsConfig
  sync?: SyncConfig
  mcp?: McpConfig
  archive?: ArchiveConfig
}

/**
 * Unified configuration file format
 *
 * Contains codex section and optionally other sections (file, etc.)
 */
export interface UnifiedConfig {
  codex?: CodexYamlConfig
  file?: FileConfig
  [key: string]: unknown
}

/**
 * Options for reading configuration
 */
export interface ReadConfigOptions {
  /**
   * Whether to expand environment variables (default: true)
   */
  expandEnv?: boolean

  /**
   * Environment variables to use (default: process.env)
   */
  env?: Record<string, string | undefined>

  /**
   * Whether to warn about missing env vars (default: false)
   */
  warnOnMissingEnv?: boolean
}

/**
 * Read and parse a YAML configuration file
 *
 * Supports both unified config format (with `codex:` section)
 * and legacy flat format. Automatically expands environment variables.
 *
 * @example
 * ```typescript
 * // Unified format (recommended)
 * // config.yaml:
 * // codex:
 * //   organization: myorg
 * //   storage:
 * //     - type: github
 * //       token: ${GITHUB_TOKEN}
 *
 * const config = await readCodexConfig('.fractary/config.yaml')
 * // config.organization === 'myorg'
 * // config.storage[0].token === actual GITHUB_TOKEN value
 * ```
 */
export async function readCodexConfig(
  configPath: string,
  options: ReadConfigOptions = {}
): Promise<CodexYamlConfig> {
  const content = await fs.readFile(configPath, 'utf-8')
  const rawConfig = yaml.load(content) as Record<string, unknown>

  // Handle unified config format (has `codex:` section)
  // Note: We use double cast (as unknown as T) because js-yaml returns
  // a generic object type that doesn't overlap with our strict interface.
  // The runtime check (rawConfig?.codex && typeof ...) ensures safety.
  let config: CodexYamlConfig
  if (rawConfig?.codex && typeof rawConfig.codex === 'object') {
    config = rawConfig.codex as unknown as CodexYamlConfig
  } else {
    // Legacy flat format - treat entire config as CodexYamlConfig
    config = rawConfig as unknown as CodexYamlConfig
  }

  if (!config.organization) {
    throw new Error('Invalid config: organization is required')
  }

  // Expand environment variables by default
  if (options.expandEnv !== false) {
    const envOptions: ExpandEnvOptions = {
      env: options.env,
      warnOnMissing: options.warnOnMissingEnv,
    }
    config = expandEnvVarsInConfig(config, envOptions)
  }

  return config
}

/**
 * Read the full unified configuration file
 *
 * Returns the complete config including non-codex sections (file, etc.)
 *
 * @example
 * ```typescript
 * const unified = await readUnifiedConfig('.fractary/config.yaml')
 * // unified.codex - Codex configuration
 * // unified.file - File plugin configuration
 * ```
 */
export async function readUnifiedConfig(
  configPath: string,
  options: ReadConfigOptions = {}
): Promise<UnifiedConfig> {
  const content = await fs.readFile(configPath, 'utf-8')
  let config = yaml.load(content) as UnifiedConfig

  // Expand environment variables by default
  if (options.expandEnv !== false) {
    const envOptions: ExpandEnvOptions = {
      env: options.env,
      warnOnMissing: options.warnOnMissingEnv,
    }
    config = expandEnvVarsInConfig(config, envOptions)
  }

  return config
}

/**
 * Check if a config file uses the unified format
 */
export function isUnifiedConfig(config: unknown): config is UnifiedConfig {
  if (config === null || typeof config !== 'object') {
    return false
  }
  const maybeUnified = config as Record<string, unknown>
  // Check for codex section that is a non-null object
  // Note: typeof null === 'object' in JS, so we need explicit null check
  return (
    'codex' in maybeUnified &&
    maybeUnified.codex !== null &&
    typeof maybeUnified.codex === 'object'
  )
}
