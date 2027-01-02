# Sync

Synchronize project files with a central codex repository — push local files to the codex repo, pull shared content from it, or both.

## Quick Reference

| Operation | CLI | Plugin |
|-----------|-----|--------|
| [Sync (bidirectional)](#sync) | `fractary-codex sync` | `/fractary-codex-sync` |
| [Sync to codex only](#sync) | `fractary-codex sync --direction to-codex` | `/fractary-codex-sync --to-codex` |
| [Sync from codex only](#sync) | `fractary-codex sync --direction from-codex` | `/fractary-codex-sync --from-codex` |
| [Preview sync](#preview-dry-run) | `fractary-codex sync --dry-run` | `/fractary-codex-sync --dry-run` |

> Sync is not available via SDK or MCP — use the CLI or Claude Code plugin.

---

## Sync

Synchronizes your project with the codex repository based on the `sync:` patterns in your `.fractary/config.yaml`.

**Default behavior:**
- `to_codex` patterns: copies matching local files to the codex repository
- `from_codex` patterns: pulls matching files from the codex repository into your project
- Maps to the `main` branch of the codex repository (environment: `prod`)

### Sync: Plugin

```
/fractary-codex-sync
```

**Options:**
- `--to-codex` — Push to codex only (skip pulling)
- `--from-codex` — Pull from codex only (skip pushing)
- `--dry-run` — Preview changes without syncing
- `--env <env>` — Target environment (`dev`, `test`, `staging`, `prod`)
- `--work-id <id>` — GitHub issue number to scope the sync

When `--work-id` is provided, the skill analyzes the GitHub issue to infer relevant file patterns and narrows the sync scope automatically.

### Sync: CLI

```bash
fractary-codex sync [name] [options]
```

| Option | Default | Description |
|--------|---------|-------------|
| `--direction <dir>` | `bidirectional` | `to-codex`, `from-codex`, or `bidirectional` |
| `--env <env>` | `prod` | Environment: `dev`, `test`, `staging`, `prod` |
| `--dry-run` | `false` | Preview changes without syncing |
| `--include <pattern>` | — | Include pattern (repeatable, overrides config) |
| `--exclude <pattern>` | — | Exclude pattern (repeatable) |
| `--force` | `false` | Force sync without timestamp checks |
| `--work-id <id>` | — | Scope sync to a GitHub issue |
| `--json` | `false` | Output as JSON |

**Examples:**

```bash
# Preview bidirectional sync
fractary-codex sync --dry-run

# Run full bidirectional sync
fractary-codex sync

# Push to codex only
fractary-codex sync --direction to-codex

# Pull from codex only
fractary-codex sync --direction from-codex

# Sync scoped to a GitHub issue
fractary-codex sync --work-id 42

# Sync to the test branch (test environment)
fractary-codex sync --env test
```

---

## Preview (Dry Run)

Run a sync preview to see what files would be pushed or pulled without making any changes.

### Preview: Plugin

```
/fractary-codex-sync --dry-run
```

### Preview: CLI

```bash
fractary-codex sync --dry-run
```

---

## Environment Mapping

The `--env` flag controls which branch of the codex repository is used:

| Environment | Branch |
|-------------|--------|
| `prod` (default) | `main` |
| `staging` | `staging` |
| `test` | `test` |
| `dev` | `develop` |

---

## Sync Configuration

Sync patterns are defined in `.fractary/config.yaml`:

```yaml
codex:
  sync:
    to_codex:
      include:
        - docs/**
        - README.md
        - CLAUDE.md
      exclude:
        - "*.tmp"
    from_codex:
      include:
        - codex://{org}/{codex_repo}/docs/**   # shared org docs
        - codex://{org}/{codex_repo}/.fractary/codex/memory/**
```

**Placeholders** in `from_codex` patterns are expanded from config values:
- `{org}` → your organization slug
- `{project}` → your project name
- `{codex_repo}` → your codex repository name

### Memory Entries by Status

`to_codex.memory_statuses` lists the statuses of the memory entries that are sent to the codex repository. Without the key every entry is sent.

```yaml
codex:
  sync:
    to_codex:
      include:
        - docs/**
        - .fractary/codex/memory/**
      memory_statuses: [unverified, verified]
```

- **Values:** a list of `draft`, `unverified`, `verified` and `deprecated`. Anything else is an error. An empty list sends no entry.
- **Which files:** files under `memory/**` and `.fractary/codex/memory/**` whose front matter names a `title`, a `memory_id` or an `id`. Any other file is sent as before, also in those folders. The `include` patterns still decide which files are looked at.
- **No status:** an entry with no status, or with one that is not a text, is not sent.
- **Entries sent earlier:** when an entry leaves the list, for example because it was deprecated, the next sync with `--direction to-codex` removes it from the codex repository. So does the first one after the key is set, for entries that were sent before. Your local file stays. A project that already pulled the entry keeps its copy. An entry that you deleted locally is not removed by this key.

The output of `sync` lists each entry that is held back, with the reason, and `--dry-run` also shows what would be removed.

The key applies to sending only. `from_codex` does not read it.

See [Configuration Reference](../configuration.md#sync-configuration) for full sync config options.

---

## Sync Manifest

After a sync with `--direction from-codex`, the file `sync-manifest.json` at the top of the cache folder (`.fractary/codex/cache/`) says what was pulled, and from which commit of the codex repository. `.fractary/.gitignore` excludes that folder, so the file is not committed.

```json
{
  "version": 1,
  "org": "myorg",
  "project": "my-project",
  "lastSync": 1798892884072,
  "entries": {
    "projects/shared/docs/a.md": {
      "path": "projects/shared/docs/a.md",
      "hash": "e1e9237d",
      "size": 5,
      "syncedAt": 1798892884072,
      "source": "remote",
      "codexCommit": "5d63eea5561a7c11e5d5aed3b7d89da0d6294577"
    }
  },
  "codexCommit": "5d63eea5561a7c11e5d5aed3b7d89da0d6294577"
}
```

- **`codexCommit` of the manifest:** the commit that the last pull read. It is missing when git could not give the commit.
- **`codexCommit` of an entry:** the commit that this file was read at. A file that the last pull no longer held keeps its entry, with the commit of the pull that it came from. Its copy in the cache folder stays too.
- **When it is written:** only by a pull, also by one that finds no file. A dry run and the directions `to-codex` and `bidirectional` do not write it. A file whose copy failed is not recorded; an earlier entry for it stays.
- **`cache-clear` does not remove it.** After `cache-clear --all` has removed pulled files, the manifest still names them. The next pull updates the entries of the files that it holds. To start again, delete the file.

Nothing reads the manifest to decide what to sync. The output of a pull names the commit as well: shortened in the text, and as `codexCommit` with `--json`.

---

## See Also

- [Getting Started Guide](../getting-started.md) — First sync walkthrough and codex repo setup
- [Configuration Operations](./config.md) — Initialize and update sync configuration
- [Configuration Reference](../configuration.md) — Full sync config schema
