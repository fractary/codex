# MCP Server

Documentation for `@fractary/codex-mcp` - Model Context Protocol server for AI agent integration.

## Overview

Standalone MCP server that exposes Fractary Codex functionality as tools for AI agents. Supports stdio (default) and HTTP/SSE transports.

## Installation

```bash
# Direct usage (recommended)
npx @fractary/codex-mcp

# Global install
npm install -g @fractary/codex-mcp
```

## Quick Start

### Claude Code Integration

Add to `.mcp.json` in your project root:

```json
{
  "mcpServers": {
    "fractary-codex": {
      "command": "npx",
      "args": ["-y", "@fractary/codex-mcp", "--config", ".fractary/config.yaml"]
    }
  }
}
```

After configuration, reference documents in conversations:

```
codex://myorg/project/docs/api.md
```

### Stdio Mode (default)

```bash
fractary-codex-mcp --config .fractary/config.yaml
```

### HTTP Mode

```bash
fractary-codex-mcp --port 3000 --host localhost
```

## Available Tools

| Tool | Description |
|------|-------------|
| `codex_document_fetch` | Fetch a document by codex:// URI |
| `codex_cache_list` | List cached documents |
| `codex_cache_clear` | Clear cache entries by pattern |
| `codex_cache_stats` | Get cache statistics |
| `codex_cache_health` | Run health diagnostics |
| `codex_file_sources_list` | List file plugin sources |
| `codex_memory_list` | List memory entries |
| `codex_memory_show` | Show a memory entry by its ID |
| `codex_memory_search` | Search memory entries |

### codex_document_fetch

Fetch a document by its codex:// URI with automatic caching.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `uri` | string | yes | Codex URI (e.g., `codex://org/project/docs/file.md`) |
| `noCache` | boolean | no | Bypass cache and fetch fresh content |
| `branch` | string | no | Git branch to fetch from (default: `main`) |

### codex_cache_list

List documents currently in the cache.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `org` | string | no | Filter by organization |
| `project` | string | no | Filter by project |
| `includeExpired` | boolean | no | Include expired cache entries |

### codex_cache_clear

Clear cache entries matching a pattern.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `pattern` | string | **yes** | URI pattern to invalidate (supports regex) |

### codex_cache_stats

Get cache statistics (entry count, total size, hit rates).

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `json` | boolean | no | Return raw JSON stats object |

### codex_cache_health

Run diagnostics on the codex setup.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `json` | boolean | no | Return raw JSON health check results |

### codex_file_sources_list

List configured file plugin sources. No parameters.

### codex_memory_list

List the memory entries of the project, ordered by ID, without their body.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `type` | string | no | Filter by memory type: `troubleshooting`, `architectural-decision`, `performance`, `pattern`, `integration` or `convention` |
| `status` | string[] | no | Filter by any of these statuses: `draft`, `unverified`, `verified`, `deprecated` (default: every status) |
| `limit` | integer | no | Maximum number of entries to return, 0 or more (default: no limit) |
| `at` | string | no | Read the entries as they were at a commit: an ID, a branch, a tag, `HEAD~1` (default: the working tree) |

### codex_memory_show

Show the memory entry with an ID, with its body. If several files have the ID, all are returned. An unknown ID is an error.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string | yes | The whole ID of the entry |
| `at` | string | no | Read the entry as it was at a commit (default: the working tree) |

### codex_memory_search

Search the memory entries, best score first. Equal scores are ordered by ID.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `text` | string | no | Raise the score of entries that match in symptoms, keywords, description or title. It does not leave out the others |
| `type` | string | no | Filter by memory type |
| `category` | string | no | Filter by category |
| `phase` | string | no | Filter by workflow phase |
| `agent` | string | no | Filter by agent name |
| `tags` | string[] | no | Filter by any of these tags |
| `status` | string[] | no | Filter by any of these statuses (default: every status) |
| `limit` | integer | no | Maximum number of entries to return, 0 or more (default: 20) |
| `at` | string | no | Read the entries as they were at a commit (default: the working tree) |
| `includeBody` | boolean | no | Return the body of each entry (default: `false`) |

**Example call:**

```json
{
  "name": "codex_memory_search",
  "arguments": {
    "text": "Cannot find module",
    "type": "troubleshooting",
    "status": ["unverified", "verified"],
    "at": "HEAD"
  }
}
```

### Notes on the memory tools

The three tools only read. They change no entry. The project is the one in the working directory of the server.

- Without `at`, they read the working tree, with the entries synced from other projects. The index file `memory-index.json` is written into the cache folder (`.fractary/codex/cache/`), and no other file.
- With `at`, they read the project's own entries at that commit. Nothing is written, not even the index file. Synced entries are not read. It needs git.
- Without `status`, entries of every status are returned, drafts and deprecated entries included.

The result is JSON, with the same shape for all three tools:

```json
{
  "commit": null,
  "total": 1,
  "entries": [
    {
      "id": "MEM-TS-001-esm-import-extension-required",
      "path": ".fractary/codex/memory/troubleshooting/MEM-TS-001-esm-import-extension-required.md",
      "hash": "ea78c14fbd963c452a091a7e8aaf3a2e7a5a81ce",
      "source": "local",
      "frontmatter": { "title": "ESM import extension required", "status": "verified" },
      "body": "...",
      "score": 20
    }
  ]
}
```

- `commit`: the full ID of the commit that was read, `null` for the working tree.
- `total`: the number of matching entries before `limit` was applied.
- `path`: from the project root in the working tree, and from the repository root at a commit.
- `hash`: the git object ID of the file's content. In the working tree it is computed as SHA-1 from the bytes of the file, so it can differ from git's ID when git changes line endings or uses SHA-256.
- `source`: `local`, or `<org>/<project>` for a synced entry.
- `body`: in `codex_memory_show`, and in `codex_memory_search` with `includeBody: true`.
- `score`: in `codex_memory_search` only.

An argument that is not valid, such as an unknown status or a commit that does not exist, gives a tool error with a message.

## Configuration

Uses `.fractary/config.yaml`:

```yaml
codex:
  schema_version: "2.0"
  organization: myorg
  project: myproject
  codex_repo: codex.myorg.com
  remotes:
    myorg/codex.myorg.com:
      token: ${GITHUB_TOKEN}
```

See [Configuration Guide](../configuration.md) for the full reference.

## Environment Variables

| Variable | Description |
|----------|-------------|
| `GITHUB_TOKEN` | GitHub API token for private repository access |

## Authentication

### GitHub Token

```bash
export GITHUB_TOKEN="ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
```

### Multiple Organizations

Configure per-remote authentication in config:

```yaml
codex:
  remotes:
    myorg/codex.myorg.com:
      token: ${GITHUB_TOKEN}
    partner-org/shared-specs:
      token: ${PARTNER_GITHUB_TOKEN}
```

### Token Scopes

| Use Case | Required Scopes |
|----------|----------------|
| Public repos only | None |
| Private repos (read) | `repo` |
| Organization repos | `repo`, `read:org` |

## Troubleshooting

### Server Not Starting

```bash
# Check config
cat .fractary/config.yaml

# Verify package
npx @fractary/codex-mcp --help
```

### Tools Not Available in Claude

1. Restart Claude Code after adding `.mcp.json`
2. Verify config path is correct
3. Check `fractary-codex cache-health`

### Fetch Returns 404

1. Verify URI format: `codex://org/project/path`
2. Check file exists in repository
3. Verify `GITHUB_TOKEN` has access

### Stale Content

```bash
fractary-codex document-fetch codex://org/project/file.md --bypass-cache
fractary-codex cache-clear --pattern "codex://org/project/*"
```

## See Also

- [Configuration Guide](../configuration.md)
- [SDK Reference](../sdk/js/)
- [CLI Reference](../cli/)
