/**
 * End-to-end test of the manifest that a pull writes
 *
 * Runs the real command. Git is told to take a local bare repository in place
 * of the GitHub URL, so there is no network.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { calculateContentHash, createLocalStorage, type SyncPlan } from '@fractary/codex';
import { syncCommand } from '../../src/commands/sync.js';
import { DEFAULT_FRACTARY_GITIGNORE } from '../../src/config/gitignore-utils.js';
import * as codexRepository from '../../src/utils/codex-repository.js';
import { recordPull } from '../../src/utils/sync-manifest.js';

const CACHE = '.fractary/codex/cache';
const MANIFEST = `${CACHE}/sync-manifest.json`;

describe('sync manifest, end to end', () => {
  const cwd = process.cwd();
  let temp: string;
  let project: string;
  let bare: string;
  let seed: string;

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: temp, encoding: 'utf-8', stdio: 'pipe' }).trim();
  const head = () => git('--git-dir', bare, 'rev-parse', 'main');
  const readManifest = async () =>
    JSON.parse(await fs.readFile(path.join(project, MANIFEST), 'utf-8'));
  const manifestExists = () =>
    fs.access(path.join(project, MANIFEST)).then(() => true, () => false);

  async function write(root: string, files: Record<string, string | Buffer>) {
    for (const [file, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), content);
    }
  }

  function commitToCodex(): string {
    git('-C', seed, 'add', '-A');
    git('-C', seed, 'commit', '--quiet', '-m', 'Change');
    git('-C', seed, 'push', '--quiet', bare, 'main');
    return head();
  }

  async function sync(...args: string[]): Promise<string> {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await syncCommand().parseAsync(args, { from: 'user' });
      // eslint-disable-next-line no-control-regex
      return log.mock.calls.map(call => call.join(' ')).join('\n').replace(/\x1b\[\d+m/g, '');
    } finally {
      log.mockRestore();
    }
  }
  const pull = (...args: string[]) => sync('--direction', 'from-codex', ...args);
  /** With --json a pull prints a first object of its own, and then the result */
  const pullJson = async (...args: string[]) => {
    const output = await pull('--json', ...args);
    return JSON.parse(output.slice(output.indexOf('\n{') + 1));
  };

  const a = 'projects/shared/docs/a.md';
  const b = 'projects/shared/docs/b.md';
  const image = 'projects/shared/docs/image.bin';
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80]);

  beforeEach(async () => {
    temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sync-manifest-e2e-')));
    project = path.join(temp, 'project');
    bare = path.join(temp, 'codex.git');
    seed = path.join(temp, 'seed');

    vi.stubEnv('TMPDIR', temp); // where the command puts its clone
    vi.stubEnv('GITHUB_TOKEN', '');
    vi.stubEnv('GH_TOKEN', '');
    for (const role of ['AUTHOR', 'COMMITTER']) {
      vi.stubEnv(`GIT_${role}_NAME`, 'Test');
      vi.stubEnv(`GIT_${role}_EMAIL`, 'test@example.com');
    }
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', `url.${pathToFileURL(bare).href}.insteadOf`);
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'https://github.com/testorg/codex.testorg.com.git');

    git('init', '--quiet', '--bare', '--initial-branch=main', bare);
    git('init', '--quiet', '--initial-branch=main', seed);
    await write(seed, { [a]: '# A\n', [b]: '# B\n', [image]: bytes, 'projects/other/c.md': '# C\n' });
    commitToCodex();

    await write(project, {
      '.fractary/.gitignore': DEFAULT_FRACTARY_GITIGNORE,
      '.fractary/config.yaml': [
        'codex:',
        '  organization: testorg',
        '  project: testproject',
        '  codex_repo: codex.testorg.com',
        '  sync:',
        '    to_codex:',
        '      include: [docs/**]',
        '    from_codex:',
        '      include: ["codex://testorg/shared/docs/**"]',
        ''
      ].join('\n'),
      'docs/own.md': '# Own\n'
    });
    git('init', '--quiet', '--initial-branch=main', project);
    git('-C', project, 'add', '-A');
    git('-C', project, 'commit', '--quiet', '-m', 'Project');
    process.chdir(project);
  });

  afterEach(async () => {
    process.chdir(cwd);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(temp, { recursive: true, force: true });
  });

  it('records each pulled file and the commit, and adds no untracked file', async () => {
    const output = await pull();

    const manifest = await readManifest();
    expect(manifest).toMatchObject({
      version: 1,
      org: 'testorg',
      project: 'testproject',
      codexCommit: head()
    });
    expect(Object.keys(manifest.entries).sort()).toEqual([a, b, image]);
    for (const [file, content] of [[a, Buffer.from('# A\n')], [image, bytes]] as const) {
      expect(manifest.entries[file]).toMatchObject({
        path: file,
        hash: calculateContentHash(content),
        size: content.length,
        source: 'remote',
        codexCommit: head()
      });
    }
    expect(output).toContain(`Codex commit: ${head().slice(0, 7)}`);
    expect(git('-C', project, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('updates the entries of a second pull, and keeps the commit of the others', async () => {
    const first = head();
    await pull();

    await write(seed, { [a]: '# A, changed\n' });
    await fs.rm(path.join(seed, b));
    const second = commitToCodex();
    await pull();

    const manifest = await readManifest();
    expect(second).not.toBe(first);
    expect(manifest.codexCommit).toBe(second);
    expect(manifest.entries[a]).toMatchObject({
      codexCommit: second,
      hash: calculateContentHash(Buffer.from('# A, changed\n'))
    });
    expect(manifest.entries[image].codexCommit).toBe(second);
    expect(manifest.entries[b].codexCommit).toBe(first);
  });

  it('does not record a file whose copy failed', async () => {
    // A folder stands where the file has to go
    await fs.mkdir(path.join(project, CACHE, a), { recursive: true });

    const result = await pullJson();

    expect(result.result.errors.map((e: { path: string }) => e.path)).toEqual([a]);
    expect(Object.keys((await readManifest()).entries).sort()).toEqual([b, image]);
  });

  it('keeps the earlier entry of a file whose copy failed', async () => {
    const first = head();
    await pull();
    await write(seed, { [a]: '# A, changed\n' });
    const second = commitToCodex();
    // Can be read and not written
    await fs.chmod(path.join(project, CACHE, a), 0o444);

    const result = await pullJson();

    expect(result.result.failed).toBe(1);
    const { entries } = await readManifest();
    expect(entries[a]).toMatchObject({
      codexCommit: first,
      hash: calculateContentHash(Buffer.from('# A\n'))
    });
    expect(entries[b].codexCommit).toBe(second);
  });

  it('names the commit in the JSON output', async () => {
    expect((await pullJson()).codexCommit).toBe(head());
  });

  it('writes nothing on a dry run', async () => {
    expect((await pullJson('--dry-run')).codexCommit).toBe(head());
    await pull('--dry-run');
    expect(await manifestExists()).toBe(false);

    await pull();
    const before = await fs.readFile(path.join(project, MANIFEST), 'utf-8');
    await write(seed, { [a]: '# A, changed\n' });
    commitToCodex();
    await pull('--dry-run');
    expect(await fs.readFile(path.join(project, MANIFEST), 'utf-8')).toBe(before);
  });

  it('records the commit of a pull that finds no file', async () => {
    await pull();
    const first = head();
    await fs.rm(path.join(seed, 'projects/shared'), { recursive: true });
    const second = commitToCodex();

    await pull('--dry-run');
    expect((await readManifest()).codexCommit).toBe(first);

    expect((await pullJson()).codexCommit).toBe(second);
    const manifest = await readManifest();
    expect(manifest.codexCommit).toBe(second);
    expect(manifest.entries[a].codexCommit).toBe(first);
  });

  it.each(['to-codex', 'bidirectional'])('writes nothing and names no commit for %s', async direction => {
    const output = await sync('--direction', direction, '--json');

    expect(JSON.parse(output)).toMatchObject({ result: { synced: 1 } });
    expect(output).not.toContain('codexCommit');
    // And again, with nothing left to send
    expect(await sync('--direction', direction)).not.toContain('Codex commit');

    // Not in the project, and not in the clone that a send writes to
    const everything = (await fs.readdir(temp, { recursive: true })).map(String);
    expect(everything.some(file => file.includes('fractary-codex-clone'))).toBe(true);
    expect(everything.filter(file => file.endsWith('sync-manifest.json'))).toEqual([]);
    expect(git('--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('sync-manifest');
  });

  it('succeeds without a commit when the commit cannot be read', async () => {
    vi.spyOn(codexRepository, 'readCodexCommit').mockRejectedValue(new Error('No git'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await pullJson();

    expect(result).toMatchObject({ status: 'success', codexCommit: null });
    expect(warn.mock.calls.flat().join(' ')).toContain('Could not read the commit');
    const manifest = await readManifest();
    expect(manifest).not.toHaveProperty('codexCommit');
    expect(manifest.entries[a].source).toBe('remote');
    expect(manifest.entries[a]).not.toHaveProperty('codexCommit');
  });

  it('records a file that the plan skipped as identical, and no other skipped file', async () => {
    await write(project, { [`${CACHE}/${a}`]: '# A\n', [`${CACHE}/${b}`]: '# B\n' });
    const plan: SyncPlan = {
      direction: 'from-codex',
      source: seed,
      target: CACHE,
      files: [],
      totalFiles: 0,
      totalBytes: 0,
      conflicts: [],
      skipped: [
        { path: a, operation: 'skip', reason: 'Files are identical' },
        { path: b, operation: 'skip', reason: 'Excluded by rule: **/b.md' },
        { path: image, operation: 'skip', reason: 'Files are identical' } // not in the cache
      ]
    };

    await recordPull({
      localStorage: createLocalStorage({ baseDir: project }),
      organization: 'testorg',
      project: 'testproject',
      plan,
      failed: [],
      codexCommit: head()
    });

    const { entries } = await readManifest();
    expect(Object.keys(entries)).toEqual([a]);
    expect(entries[a]).toMatchObject({
      hash: calculateContentHash(Buffer.from('# A\n')),
      size: 4,
      codexCommit: head()
    });
  });
});
