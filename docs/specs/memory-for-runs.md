# Memory for runs: what Codex provides

| Field | Value |
|-------|-------|
| **Status** | Proposed |
| **Created** | 2026-12-31 |
| **Author** | claude-code |
| **Number** | None. The owner left this spec without a number for now (§9) |
| **Related** | `fractary/faber` `docs/specs/learning-over-time.md`; `SPEC-00026-claude-memory-bridge-and-session-logs.md` |

**On the number.** `docs/specs/` holds `SPEC-00016` and `SPEC-00026`, and three files without a number under `docs/specs/specs/`. The repository writes down no rule for the next number, and the memory module cites SPEC-00034, which is not in the repository (C11). So this file has a name and no number. SPEC-00034 has since been found in `fractary/faber` (§9).

## 1. Why

**Decided by the owner on 2026-12-31.** A FABER run may be made on a machine that is created for it and deleted when the run ends. So nothing an agent learned is kept on one machine only, and the code host alone must be enough to carry it to the next machine. The owner also decided that day that agents and workflows should later improve over time. That asks nothing of Codex beyond this file.

What agents learn must therefore be files in a repository, which code writes and reads. Codex already has the place: the memory type, under `.fractary/codex/memory/`. The full design is in `fractary/faber`, `docs/specs/learning-over-time.md`. It is proposed, not decided. In short:

- An agent proposes an entry. Code writes it through Codex's writer, as a `draft`, and stamps which run and step it came from.
- A person keeps an entry by merging a pull request that holds entries only. In it the entry's status is `unverified`.
- Code gives a run only kept entries, with status `unverified` or `verified`, read as they were at the commit the run started from. A run never reads what it wrote itself.
- How often an entry was used is counted from run records. Nothing writes a count into the entry.

This file says only what Codex must provide for that. It stands by itself: a session in this repository needs no other document. Everything below is proposed.

## 2. Terms

| Term | Meaning |
|---|---|
| Entry | One file of the memory type: front matter and a body |
| Proposal | An entry that code wrote for a run, on an agent's proposal. Its status is `draft`, and it has an origin |
| Origin | Which writer, run and step an entry came from. Code stamps it, and a caller cannot set it |
| Kept entry | An entry on the default branch of its repository, with status `unverified` or `verified` |
| At a commit | As the files were in a given commit, read through git objects, whatever the working tree holds |
| Harness memory | A memory folder that an agent harness keeps by itself on a machine, outside the repository |

## 3. Findings

Paths are relative to this repository at `779d074`. One finding names the `faber` repository, at `64dfd4c`. Nothing was run. Findings come from reading code and documents.

| # | Finding | Evidence |
|---|---|---|
| C1 | The memory type is built in: files under `memory/**` and `.fractary/codex/memory/**`. The type also lists `syncPatterns`, and no code outside the type definitions reads them. | `sdk/js/src/types/built-in.ts:25,132-147`; `sdk/js/src/types/custom.ts:21,161` |
| C2 | The writer takes the next ID from the highest sequence number in the local type folder. It writes `status: draft` and `success_count: 0`, then spreads the caller's front matter over them, so a caller can set any status and any key. Only the type and the ID are protected. For a near-duplicate it writes nothing and returns the existing entry. | `sdk/js/src/memory/writer.ts:76-95,162-195,331-352` |
| C3 | The searcher reads the working tree and the cache folder, and writes an index file into the cache folder. It filters by status only when the query names one. It ranks by the success count in the file, a verified mark, agent and phase matches, and local before synced. | `sdk/js/src/memory/searcher.ts:139-168,188-225,230-287,292-318,374-383` |
| C4 | Front matter is read by a hand-written parser that takes flat keys and simple lists only. The writer has its own serializer and a second parser. `id` is accepted as a legacy key, but `type` is not read as `memory_type`, so a search that names a type misses an entry that says `type:`. | `sdk/js/src/memory/searcher.ts:29-110,194`; `sdk/js/src/memory/writer.ts:39-71,229-302`; `sdk/js/src/memory/types.ts:78-82` |
| C5 | The create skill disagrees with itself. Its instructions show `id` and `type`, and its templates write `memory_id` and `memory_type`. It counts files for the next sequence number, where the SDK takes the highest number plus one. | `plugins/codex/skills/fractary-codex-memory-create/SKILL.md:31-44`; `plugins/codex/skills/fractary-codex-memory-create/templates/troubleshooting.md:1-8`; `plugins/codex/skills/fractary-codex-memory-create/docs/id-generation.md:16-22` |
| C6 | Statuses are `draft`, `unverified`, `verified` and `deprecated`. Every new entry is a `draft`. Only the audit skill changes a status, and it asks the user first. So an entry stays a `draft` until an audit. | `sdk/js/src/memory/types.ts:22`; `sdk/js/src/memory/writer.ts:186`; `plugins/codex/skills/fractary-codex-memory-create/SKILL.md:49`; `plugins/codex/skills/fractary-codex-memory-audit/SKILL.md:22-26` |
| C7 | The SDK exports the writer and the searcher, and nothing in this repository calls them: no command, no MCP tool and no test. FABER's SDK wraps both behind an adapter that loads this package at run time, and nothing found there calls the wrapper. | `sdk/js/src/index.ts:437-456`; `cli/src/commands/`; `mcp/server/src/tools.ts:25-108`; `sdk/js/tests/unit/`; faber `sdk/js/src/storage/codex-adapter.ts:361-398` |
| C8 | Sync picks files by the path patterns of the project's config and by routing. It reads no status. Its manifest records, for each file, the path, a hash, the size, a time and the side it came from. It records no commit of the codex repository. | `sdk/js/src/sync/directional-patterns.ts:28,62`; `sdk/js/src/sync/types.ts:38-67`; `docs/features/sync.md:20-25` |
| C9 | The memory type names an archive after 365 days, to cloud storage. A method returns that setting, and no caller of it was found in the SDK, the CLI or the MCP server. | `sdk/js/src/types/built-in.ts:141-142`; `sdk/js/src/types/registry.ts:186-200` |
| C10 | SPEC-00026 is not built. The plugin has six skills, and none is the bridge. It has no hooks folder, and nothing uploads session logs. | `plugins/codex/skills/`; `plugins/codex/` |
| C11 | The memory module's comments cite SPEC-00034, "Codex Memory System". That spec is not in the repository. | `sdk/js/src/memory/types.ts:5`; `sdk/js/src/memory/writer.ts:7`; `sdk/js/src/memory/searcher.ts:8` |

## 4. Changes

Sizes: **S** ≤ 1 day, **M** 2–4 days, **L** 1–2 weeks. MR1 to MR9 are the nine items of the section "Needed from Codex" in FABER's spec, in its order. The last column says whether the change alters what the SDK does for a caller that exists today.

| ID | Change | Acceptance | Size | Contract for existing callers |
|---|---|---|---|---|
| MR1 | **One front matter.** The SDK's shape is the contract: `memory_id` and `memory_type`. The create skill's instructions and documents write it, as its templates already do, and take the SDK's rule for IDs. The searcher reads `id` and `type` as legacy names (C4, C5). | An entry written by following the skill is found by a search that names its type. So is an old entry that says `id` and `type` | S | No change. It reads more than before |
| MR2 | **A proposal mode in the writer.** A new option. In it the status is always `draft`, and the writer stamps three flat keys: `origin_writer`, `origin_run_id` and `origin_step_id`. The caller can set neither. It writes no count key. It can write into a folder that the caller names, and check duplicates against the entries of a commit (MR4). The keys are flat because the parser reads flat keys only (C4). | A proposal whose front matter names a status or an origin key is refused with an error. The file holds the three origin keys. `write()` without the option does what it does today | M | No change. A new option |
| MR3 | **IDs that do not collide.** In proposal mode the ID carries a short hash where the sequence number is: a hash of the type, the title and the origin. Two machines that share no folder can then write at once (C2). Old IDs stay valid. | Two writers with separate folders give different IDs to different entries. The same proposal written twice gets the same ID | S | No change, while only proposal mode uses the new form (question 2) |
| MR4 | **Reading at a commit.** A reader that lists, parses and searches the entries of the memory folder as they were at a commit, through git objects and with no checkout. It writes no file. The same commit and query give the same entries in the same order, and ties go by ID. It needs git on the path, and only reads (C3). | An entry is changed in the working tree and not committed: a search at the commit returns the committed text. No file in the project changes. Two calls return the same list | M | No change. A new method |
| MR5 | **Status respected.** The query takes a list of statuses. A caller that names `unverified` and `verified` gets no draft and no deprecated entry. The default stays as it is for now: every entry starts as a draft, so a new default would empty today's searches (C3, C6). | Tests for the list. A search without it returns what it returns today | S | No change as proposed. A changed default would change every caller's results (question 3) |
| MR6 | **Use counts out of the file.** The searcher takes counts from the caller when they are given, and then ignores the file's. Proposal mode writes none. The documents call `success_count`, `usage_count` and `last_used` legacy (C2, C3). | With counts supplied, two entries that differ only in `success_count` rank the same. An entry's hash does not change when it is used | S | No change. Ranking differs only when a caller supplies counts |
| MR7 | **Sync carries kept entries only, and says where they came from.** A config key lists the statuses of the memory entries that sync sends to the codex repository. The default is all, as today. The manifest records the commit of the codex repository that a pull read (C8). | With the key set to `unverified` and `verified`, a draft is not sent. After a pull the manifest names the commit | M | No change with the default. The manifest gains a field |
| MR8 | **A command for memory.** `fractary-codex memory-list`, `memory-show <id>` and `memory-search`, with `--at <commit>`, `--status` and `--json`. They only read. FABER and people then call code, where today there is only skill text (C7). | `memory-search --at <commit> --json` prints each entry with its path and the hash of its content, and changes no file | M | No change. New commands |
| MR9 | **The bridge of SPEC-00026.** The owner's choice (§5). Whatever is chosen, what comes from a harness's own memory arrives as a `draft`. | Follows the choice | — | None |

**Shapes.** A sketch, so that the changes can be pictured. The names are not fixed.

```ts
// MR2, MR3: a proposal. The writer sets the status and the origin keys.
writer.write({ memory_type, title, description, body, frontmatter,
               proposal: { origin: { writer, run_id, step_id },
                           dir,     // the folder to write into
                           at } })  // the commit whose entries duplicates are checked against

// MR4, MR5, MR6: entries as they were at a commit. It writes nothing.
reader.search({ at: commit, statuses: ['unverified', 'verified'], phase, agent, text, limit },
              { counts })           // use counts by memory_id, from the caller; optional
```

**Order.** MR2 to MR5 come first. FABER's step of proposing needs MR2 and MR3, and its step of giving entries to a run needs MR4 and MR5. The first pull request adds tests for the writer, the searcher and the parser as they behave today, because none exist (C7). Then MR1, MR8, MR6 and MR7. MR9 waits for the owner. Until MR2 to MR5 land, FABER can check, stamp and filter on its own side.

## 5. What becomes of SPEC-00026

SPEC-00026 plans three things for a person who works on several machines: a bridge skill with hooks that copies entries between the harness's own memory folder and `.fractary/codex/memory/auto/`, session logs sent to storage, and other projects' memories copied into the harness's folder. None of it is built (C10).

**What it assumed.** Its section on what the harness provides says that no setting moves the harness's memory folder. That is why it copies files both ways. The documentation of the harness, Claude Code, was read on 2026-12-31 and not tested. It names a setting that moves the folder (`autoMemoryDirectory`), beside the ones that turn the memory off, which SPEC-00026 knew.

**What that changes.** If the setting works as documented, the copying, the hooks and the step that works out each machine's folder name may not be needed. A person's session can keep its memory in a folder that the person names. Three things stay true either way:

- The harness writes in its own form, not in Codex's. Something still turns such a file into a Codex entry.
- A model wrote it and no person read it. It is a `draft`, and no run is given it (§1).
- Which settings files may carry the setting was not verified. If a file that the project shares cannot, each person sets it.

FABER proposes to turn the harness's own memory off in its runs. So the bridge matters for a person's own sessions only.

**The choice is the owner's:**

1. Build the bridge as SPEC-00026 describes it.
2. Use the setting, and build only the step that turns a harness file into a draft entry.
3. Leave the harness's memory as each person's scratch, and write entries with the create skill.

**Chosen on 2027-01-01:** choice 2, once a test shows that the setting works as documented (§9).

SPEC-00026's session logs are a separate matter, and this file changes nothing about them.

## 6. Risks

| Risk | Mitigation |
|---|---|
| A changed default breaks a caller of the published package: the status filter, the ranking or the form of an ID | Every change is an added option, and the defaults stay (the last column of §4). A default changes only in a major version, after the owner's answer |
| The hand-written parser misreads a new key | The origin keys are flat. The first pull request adds tests for the parser (C4, C7) |
| Reading at a commit is slow in a large repository | It reads one folder's tree and its blobs. It may keep a cache by tree ID, outside tracked files |
| Drafts that sync already sent to other projects stay there | MR7 is a setting. A review of existing entries comes before any new default (question 3) |
| This file and SPEC-00034 disagree | Question 1 |

## 7. Not verified

- Nothing was run. The memory module has no tests, so its behaviour was read from code.
- The harness: that the setting moves the folder as documented, and from which settings files it is accepted.
- Whether anything outside this repository and FABER calls the memory API of the published package.
- Whether a skill or a script of the plugin archives memory files. C9 covers the SDK, the CLI and the MCP server only.
- SPEC-00034 was not found when this file was written. It is in `fractary/faber` (§9), and nobody has yet read it against this file, so this file may repeat or contradict it.
- FABER's spec was being written on the same day. For FABER's side that file holds. For what Codex provides, this one does.

## 8. Open questions for the owner

All seven are answered in §9.

1. **The number** of this spec, and where SPEC-00034 is.
2. **IDs.** Do only proposals get the new form (MR3), or every new entry?
3. **The default search.** Does it later leave out drafts (MR5)? Existing entries are drafts until an audit, so they need a review first.
4. **Keeping.** Is `unverified` the right status for an entry that a person kept by merging it, or does keeping need a mark of its own?
5. **SPEC-00026.** Which of the three choices of §5. And may a person's own session be given other projects' entries that nobody kept for this project?
6. **Sync.** Do drafts stop crossing to other projects by default (MR7), and from when?
7. **MCP.** Tools for memory beside the command (MR8)?

## 9. Answers of the owner

Given on 2027-01-01. Question 2 was answered earlier, with the go for MR2 to MR5. Pull request #111 added the tests, and #112 to #115 built MR4, MR5, MR2 and MR3. Pull requests #117 to #120 then built the four matters of the second table, #123 and #124 built MR7, #125 built MR8, and #126 built the tools of answer 7. Nothing else in this section is built.

**To the questions of §8.**

| # | Answer | What follows |
|---|---|---|
| 1 | The spec stays without a number for now. SPEC-00034 is in `fractary/faber`, archived at `docs/_archive/specs/SPEC-00034-codex-memory.md` (at `25949d5`) | Nobody has yet read it against this file. At a first look it lists the same four statuses, and does not say what moves an entry from `draft` to `unverified` |
| 2 | Only proposals get the new form of ID | Built as MR3 (#115). A plain `write()` keeps its sequence numbers |
| 3 | Yes. A search that names no status will return kept entries only, `unverified` and `verified`. A `draft` or a `deprecated` entry comes back when the query asks for it | In a release marked as breaking, and only after the existing entries were reviewed and given a status. Until then a caller passes `statuses` (MR5, #113) |
| 4 | `unverified` is the status of an entry that a person kept by merging it. Keeping gets no mark of its own | `verified` stays for an entry that an audit or a person confirmed |
| 5 | Choice 2 of §5: use the setting, and build only the step that turns a harness file into a draft entry. A person's own session may be given another project's entry when that entry is kept in its own project, marked with the project it came from. It is not given another project's drafts | First a test that the setting works as documented, and of which settings files accept it. If it does not, the choice comes back to the owner |
| 6 | Yes. Sync will send kept entries only by default | MR7 first ships as a setting with the default "all". The default changes in the same release as the default search (answer 3), after the same review |
| 7 | Yes, read-only tools: list, show and search, over the same code as the command and after it. No tool that writes an entry | Built (#126). Proposing stays with the writer, behind code |

**To what the work found.** The tests and MR2 to MR5 left four matters for the owner. All four are built.

| Matter | Answer | Built |
|---|---|---|
| The 49 defects that the tests of #111 pin | First one pull request for the four that can break or mislead a run. Then, as its own pull request and after a check against real entries, `js-yaml` replaces both hand-written parsers and the serializer. It is already a dependency | #117 fixed the four. A malformed entry no longer makes a search with a text throw. The index is invalidated in both builds and is rebuilt when a listed file is gone. A line break in a value given to `write()` or `update()` is refused. An entry that says `type:` is found (C4). #120 replaced the parsers and the serializer, as described below |
| What `update()` may change | It refuses a change to the ID and to the origin of an entry, on every entry. The status stays free, because keeping and deprecating change it | #118. The keys are `memory_id`, the legacy `id`, and every key that starts with `origin_`. Changing, adding and removing are refused. The value that the file already holds is accepted |
| A process killed while it writes a proposal | Before, an empty file could stay at the proposal's path, and a repeat then reported the proposal as written (#115). The writer writes the text under a temporary name and links it to the final name, so that a file at the final name is always whole. Where the file system has no hard links, it writes as it did before | #119. A killed writer can leave a file with a temporary name beside the entries. Nothing removes it yet |
| Doc comments that import from a subpath | Three examples in the SDK imported from `@fractary/codex/memory`, `@fractary/codex/references` and `@fractary/codex/types`. They import from `@fractary/codex`, the only path the package exports | #117 |

**Front matter as YAML (#120).** Reading and writing changed in one pull request, because a YAML reader beside the old serializer and the old `update()` was not safe.

- **Reading.** `js-yaml` reads the block. A plain value is null, `true`, `false` or a number only when it is written as the writer writes it. Every other plain value stays a text, such as `3.10`, `007`, `1e5`, `True` or a date, so a file keeps its values when it is written again. A block that is not valid YAML is read by the old line reader. The block closes at the first line that starts with `---`, as before. The stored index has version 2.
- **Writing.** `write()`, `update()` and proposal mode write with `js-yaml`. A value must be plain data: a text, a finite number, a boolean, null, or a list or a plain object of those. A key `<<` is refused. The finished text must read back the same, and must load with the default schema of `js-yaml`, before anything is written. The value of a top-level key that starts with `origin_` is written in quotes when it looks like a date, so that a standard YAML reader takes it as text.
- **`update()`.** It keeps the body byte for byte, the line endings of the file, and every key. It accepts a key of any name. It refuses a file whose front matter is not YAML and holds a line that the line reader cannot read, and leaves that file as it is.
- **Existing entries.** A file that the old serializer wrote reads differently where its text is YAML syntax. `title: Fix #12` reads as `Fix`. A backslash inside double quotes is an escape. A value with no quotes that starts with `[`, `{` or `&` is a list, a map or an anchor. The next `update()` writes that reading back. The 27 memory and template files that were checked hold no such text.

**MR7, first half (#123).** The key is `sync.to_codex.memory_statuses`. Without it every entry is sent. With it, a send takes an entry only when its status is in the list, and an entry with no status is not sent. An entry is a file under `memory/**` or `.fractary/codex/memory/**` whose front matter reads as one. When an entry that is held back has a copy in the codex repository, the send removes that copy, so an entry that was deprecated does not stay there as a kept one. The owner chose this on 2027-01-02. A pull is not changed, and a project that already pulled such an entry keeps its copy.

**MR7, second half (#124).** Nothing wrote the sync manifest before, so a pull now starts to write one: `sync-manifest.json` at the top of the cache folder, which git ignores. It names the commit of the codex repository that the last pull read, as `codexCommit`. Each entry names the commit that its file was read at, so an entry that a later pull does not hold keeps the commit it came from. A send and a dry run write no manifest. Nothing reads the manifest yet to decide anything. The CLI must ask for the SDK of the same release, because an older SDK would write the manifest without the commit.

**MR8 (#125).** The commands are `memory-list`, `memory-show <id>` and `memory-search`. They only read. The code is `MemoryReader` in the SDK, and the commands only parse options and print, so that the tools of answer 7 can use the same code. With `--at <commit>` they read the project's own memory folder at that commit, and write nothing. Without it they read the working tree and the synced entries, and the searcher writes its index file into the cache folder as before. Each entry comes with its path and the git object ID of its content. In the working tree that ID is computed from the bytes of the file, so it differs from git's where git changes line endings. `--status` names the statuses to return. Without it every status comes back, drafts included, until the default search changes (answer 3). A status or a type that does not exist is an error. `--json` gives the same top-level shape for all three. The commands load the SDK when they run. With an SDK that has no `MemoryReader` they fail with a message that says so, and every other command still runs. The CLI should still ask for the SDK of the same release. The tools for MCP came after it (#126).

**The tools of answer 7 (#126).** The MCP server has three tools: `codex_memory_list`, `codex_memory_show` and `codex_memory_search`. They use the same code as the commands, `MemoryReader` in the SDK, and only check arguments and shape the output. The output is always JSON, in the shape that `--json` gives. A search leaves the body of each entry out, unless the call passes `includeBody: true`. The argument `at` works as `--at` does, and without `status` every status comes back. An argument that is not valid gives a tool error with a message. No tool writes, updates or promotes an entry. Without `at` the searcher writes its index file, as it does for the commands. The project is the working directory of the server. The server holds the SDK in its build, so the tools ship with a release of the MCP package.

**Still open after #120.**

- `update()` loses the comments of the front matter.
- The `memory_type` of a plain `write()` is not checked against the six types, and it becomes a folder name.
- The index misses a changed file that keeps its modification time, and a `.md` file that is no entry makes every search rebuild it.
- Of the tests that #111 named `DEFECT:`, 22 remain: 11 in the tests of the writer (slugs, duplicates and IDs), 7 in those of the searcher, and 4 on front matter that is not YAML or holds comments.
