/**
 * End-to-end test of the memory commands
 *
 * Runs the built command in its own process, so build the SDK and the CLI
 * before this test.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const CLI = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));
const MEMORY = '.fractary/codex/memory';
const CACHE = '.fractary/codex/cache';
const SYNCED = `${CACHE}/projects/testorg/other/${MEMORY}`;

const ENV = {
  ...process.env,
  NO_COLOR: '1',
  FORCE_COLOR: '0',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_SYSTEM: os.devNull,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com'
};

describe('memory commands, end to end', () => {
  let project: string;
  let commit: string;

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: project, encoding: 'utf-8', stdio: 'pipe', env: ENV }).trim();

  function write(file: string, content: string) {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), content);
  }

  const entry = (id: string, title: string, status: string, body: string) =>
    [
      '---', `memory_id: ${id}`, `title: ${title}`, 'memory_type: troubleshooting',
      `status: ${status}`, 'tags: [build]', '---', '', body, ''
    ].join('\n');

  function run(...args: string[]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], {
      cwd: project,
      encoding: 'utf-8',
      env: ENV
    });
    return { status, stdout, stderr };
  }

  function runJson(...args: string[]) {
    const { status, stdout, stderr } = run(...args, '--json');
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    // Throws when anything else is on stdout
    return JSON.parse(stdout);
  }

  function expectError(args: string[], message: string) {
    const { status, stdout, stderr } = run(...args);
    expect(stderr).toBe(`Error: ${message}\n`);
    expect(status).toBe(1);
    expect(stdout).toBe('');
  }

  const ids = (result: { entries: Array<{ id: string }> }) => result.entries.map(e => e.id);

  /** Path and bytes of every file and folder, except .git */
  function snapshot(): Record<string, string> {
    const files: Record<string, string> = {};
    const walk = (dir: string) => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name);
        const name = path.relative(project, full);
        if (name === '.git') continue;
        if (item.isDirectory()) {
          files[name] = 'folder';
          walk(full);
        } else {
          files[name] = fs.readFileSync(full).toString('base64');
        }
      }
    };
    walk(project);
    return files;
  }

  beforeEach(() => {
    if (!fs.existsSync(CLI)) throw new Error(`Build the CLI first: ${CLI} does not exist`);
    project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'memory-commands-e2e-')));
    git('init', '--quiet', '--initial-branch=main');
    write(`${MEMORY}/a.md`, entry('MEM-A', 'Clean output', 'verified', 'Committed body'));
    write(`${MEMORY}/b.md`, entry('MEM-B', 'Stale cache', 'draft', 'Second body'));
    write(`${SYNCED}/s.md`, entry('MEM-S', 'Synced entry', 'unverified', 'Synced body'));
    git('add', '-A');
    git('commit', '--quiet', '-m', 'Entries');
    commit = git('rev-parse', 'HEAD');
  });

  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true });
  });

  it('memory-search --at prints each entry with its path and hash, and changes no file', () => {
    write(`${MEMORY}/a.md`, entry('MEM-A', 'Edited title', 'draft', 'Edited body'));
    const before = snapshot();

    const result = runJson('memory-search', '--at', commit, '--text', 'clean');

    expect(Object.keys(result)).toEqual(['commit', 'total', 'entries']);
    expect(result.commit).toBe(commit);
    expect(result.total).toBe(2);
    expect(result.entries).toEqual([
      {
        id: 'MEM-A',
        path: `${MEMORY}/a.md`,
        hash: git('rev-parse', `${commit}:${MEMORY}/a.md`),
        source: 'local',
        frontmatter: {
          memory_id: 'MEM-A', title: 'Clean output', memory_type: 'troubleshooting',
          status: 'verified', tags: ['build']
        },
        body: '\nCommitted body\n',
        // 10 for verified, 10 for local, 5 for the title
        score: 25
      },
      expect.objectContaining({
        id: 'MEM-B',
        path: `${MEMORY}/b.md`,
        hash: git('rev-parse', `${commit}:${MEMORY}/b.md`),
        score: 10
      })
    ]);
    expect(snapshot()).toEqual(before);
    expect(fs.existsSync(path.join(project, CACHE, 'memory-index.json'))).toBe(false);
  });

  it('memory-list and memory-show change no file with --at', () => {
    const before = snapshot();

    expect(run('memory-list', '--at', 'HEAD').status).toBe(0);
    expect(run('memory-show', 'MEM-A', '--at', 'HEAD').status).toBe(0);

    expect(snapshot()).toEqual(before);
  });

  it('memory-list reads the working tree and writes only the index file', () => {
    const before = snapshot();

    const result = runJson('memory-list');

    expect(result.commit).toBeNull();
    expect(result.total).toBe(3);
    expect(ids(result)).toEqual(['MEM-A', 'MEM-B', 'MEM-S']);
    expect(result.entries[2].source).toBe('testorg/other');
    expect(result.entries[0].hash).toBe(git('rev-parse', `HEAD:${MEMORY}/a.md`));
    for (const item of result.entries) {
      expect(Object.keys(item)).toEqual(['id', 'path', 'hash', 'source', 'frontmatter']);
    }
    const index = path.join(CACHE, 'memory-index.json');
    const { [index]: written, ...others } = snapshot();
    expect(written).toBeDefined();
    expect(others).toEqual(before);
  });

  it('memory-list prints one line for each entry, and what the limit cut', () => {
    write(`${MEMORY}/c.md`, entry('MEM-C', '"Two\\nlines \\e[31mred"', 'draft', 'Body'));

    const all = run('memory-list').stdout;
    expect(all).toContain('working tree');
    expect(all).not.toContain('Showing');
    const line = all.split('\n').find(l => l.startsWith('MEM-C'))!;
    expect(line).toMatch(/draft +troubleshooting +Two lines \[31mred +\.fractary\/codex\/memory\/c\.md$/);

    const cut = run('memory-list', '--at', 'HEAD', '--limit', '1').stdout;
    expect(cut).toContain(`commit ${commit.slice(0, 7)}`);
    expect(cut).toContain('MEM-A');
    expect(cut).not.toContain('MEM-B');
    expect(cut).toContain('Showing 1 of 2');
  });

  it('memory-search prints the score', () => {
    const { status, stdout } = run('memory-search', '--at', 'HEAD', '--text', 'clean');

    expect(status).toBe(0);
    expect(stdout).toContain('SCORE');
    expect(stdout).toMatch(/^ +25 {2}MEM-A/m);
  });

  it('filters by status, repeated or with commas', () => {
    const kept = ['MEM-A', 'MEM-S'];
    expect(ids(runJson('memory-list', '--status', 'verified', '--status', 'unverified'))).toEqual(kept);
    expect(ids(runJson('memory-list', '--status', 'verified, unverified'))).toEqual(kept);
    expect(ids(runJson('memory-search', '--status', 'draft'))).toEqual(['MEM-B']);
  });

  it('passes each filter of memory-search on', () => {
    write(
      `${MEMORY}/f.md`,
      '---\nmemory_id: MEM-F\nmemory_type: pattern\ncategory: cat\nphases: [ph]\nagents: [ag]\ntags: [t1]\n---\n'
    );

    for (const filter of [
      ['--type', 'pattern'],
      ['--category', 'cat'],
      ['--phase', 'ph'],
      ['--agent', 'ag'],
      ['--tag', 't0', '--tag', 't1']
    ]) {
      expect(ids(runJson('memory-search', ...filter))).toEqual(['MEM-F']);
    }
    expect(ids(runJson('memory-list', '--type', 'pattern'))).toEqual(['MEM-F']);
  });

  it('an empty result is not an error', () => {
    for (const command of ['memory-list', 'memory-search']) {
      expect(runJson(command, '--status', 'deprecated', '--at', 'HEAD')).toEqual({
        commit, total: 0, entries: []
      });
      const { status, stdout } = run(command, '--status', 'deprecated');
      expect(status).toBe(0);
      expect(stdout).toContain('No memory entries found');
    }
  });

  it('memory-show prints one entry', () => {
    const result = runJson('memory-show', 'MEM-A', '--at', 'HEAD');
    expect(result).toMatchObject({ commit, total: 1, entries: [{ id: 'MEM-A', body: '\nCommitted body\n' }] });
    expect(result.entries[0]).not.toHaveProperty('score');

    const { status, stdout } = run('memory-show', 'MEM-S');
    expect(status).toBe(0);
    for (const text of ['MEM-S', `${SYNCED}/s.md`, 'testorg/other', 'status: unverified', 'Synced body']) {
      expect(stdout).toContain(text);
    }
    expect(stdout).toMatch(/[0-9a-f]{40}/);
  });

  it('memory-show fails for an unknown ID', () => {
    expectError(['memory-show', 'MEM-X'], 'No memory entry has the ID MEM-X');
    expectError(['memory-show', 'MEM-X', '--json'], 'No memory entry has the ID MEM-X');
    // Synced entries are not read at a commit
    expectError(['memory-show', 'MEM-S', '--at', 'HEAD'], 'No memory entry has the ID MEM-S');
  });

  it.each(['abc', '1.5', '-1', '5x', '', '0x10', '1e3'])('fails for the limit "%s"', limit => {
    const message = `Invalid limit: ${limit}. Expected an integer of 0 or more`;
    expectError(['memory-list', '--limit', limit], message);
    expectError(['memory-search', '--limit', limit], message);
  });

  it('takes a limit of 0', () => {
    expect(runJson('memory-list', '--limit', '0')).toEqual({ commit: null, total: 3, entries: [] });
  });

  it('fails for a status or a type that does not exist', () => {
    const message = 'Invalid status: "kept". Expected one of: draft, unverified, verified, deprecated';
    expectError(['memory-list', '--status', 'verified,kept'], message);
    expectError(['memory-search', '--status', 'kept'], message);
    const { status, stderr } = run('memory-list', '--type', 'patterns');
    expect(status).toBe(1);
    expect(stderr).toContain('Invalid memory type: "patterns". Expected one of: troubleshooting');
  });

  it('fails for a revision that names no commit', () => {
    for (const args of [['memory-list'], ['memory-show', 'MEM-A'], ['memory-search']]) {
      expectError([...args, '--at', 'unknown'], 'Not a commit: unknown');
    }
  });

  it('fails with --at outside a git repository, and reads the working tree there', () => {
    fs.rmSync(path.join(project, '.git'), { recursive: true, force: true });

    const { status, stdout, stderr } = run('memory-list', '--at', 'HEAD');
    expect(status).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toMatch(/^Error: Not a git repository: .*\n$/);
    expect(runJson('memory-list').total).toBe(3);
  });
});
