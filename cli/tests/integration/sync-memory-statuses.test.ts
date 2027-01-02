/**
 * End-to-end test of `sync` with sync.to_codex.memory_statuses
 *
 * Runs the real command: it clones, plans, executes, commits and pushes. Git
 * is told to take a local bare repository in place of the GitHub URL, so there
 * is no network.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { syncCommand } from '../../src/commands/sync.js';

const KEY = 'sync.to_codex.memory_statuses';

const entry = (status: string) =>
  `---\ntitle: A title\nmemory_id: MEM-TS-001-a-title\nstatus: ${status}\n---\n\nBody\n`;

describe('sync with memory statuses, end to end', () => {
  const cwd = process.cwd();
  let temp: string;
  let project: string;
  let bare: string;

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: temp, encoding: 'utf-8' }).trim();
  const inCodex = (...args: string[]) => git('--git-dir', bare, ...args);
  const sentFiles = () => inCodex('ls-tree', '-r', '--name-only', 'main').split('\n');
  const commits = () => Number(inCodex('rev-list', '--count', 'main'));

  async function write(root: string, files: Record<string, string>) {
    for (const [file, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), content);
    }
  }

  const configure = (statuses?: string) =>
    write(project, {
      '.fractary/config.yaml': [
        'codex:',
        '  organization: testorg',
        '  project: testproject',
        '  codex_repo: codex.testorg.com',
        '  sync:',
        '    to_codex:',
        '      include:',
        '        - .fractary/codex/memory/**',
        '        - docs/**',
        ...(statuses === undefined ? [] : [`      memory_statuses: ${statuses}`]),
        ''
      ].join('\n')
    });

  async function sync(...args: string[]): Promise<string> {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await syncCommand().parseAsync(['--direction', 'to-codex', ...args], { from: 'user' });
      // eslint-disable-next-line no-control-regex
      return log.mock.calls.map(call => call.join(' ')).join('\n').replace(/\x1b\[\d+m/g, '');
    } finally {
      log.mockRestore();
    }
  }

  beforeEach(async () => {
    temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sync-statuses-e2e-')));
    project = path.join(temp, 'project');
    bare = path.join(temp, 'codex.git');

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
    const seed = path.join(temp, 'seed');
    await write(seed, {
      'projects/testproject/.fractary/codex/memory/absent.md': entry('draft'),
      'projects/other/.fractary/codex/memory/sent.md': entry('draft')
    });
    git('-C', seed, 'init', '--quiet', '--initial-branch=main');
    git('-C', seed, 'add', '-A');
    git('-C', seed, 'commit', '--quiet', '-m', 'Seed');
    git('-C', seed, 'push', '--quiet', bare, 'main');

    await write(project, {
      '.fractary/codex/memory/sent.md': entry('verified'),
      'docs/a.md': '# A\n'
    });
    process.chdir(project);
  });

  afterEach(async () => {
    process.chdir(cwd);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fs.rm(temp, { recursive: true, force: true });
  });

  const seeded = [
    'projects/other/.fractary/codex/memory/sent.md',
    'projects/testproject/.fractary/codex/memory/absent.md'
  ];
  const sent = 'projects/testproject/.fractary/codex/memory/sent.md';
  const doc = 'projects/testproject/docs/a.md';

  it('sends every entry without the key', async () => {
    await configure();
    await write(project, { '.fractary/codex/memory/draft.md': entry('draft') });

    const output = await sync();

    expect(sentFiles()).toEqual(
      [...seeded, sent, doc, 'projects/testproject/.fractary/codex/memory/draft.md'].sort()
    );
    expect(output).not.toContain('held back');
  });

  it('holds a draft back and says why', async () => {
    await configure('[unverified, verified]');
    await write(project, { '.fractary/codex/memory/draft.md': entry('draft') });

    const output = await sync();

    expect(sentFiles()).toEqual([...seeded, sent, doc].sort());
    expect(output).toContain('Memory entries held back: 1');
    expect(output).toContain(`.fractary/codex/memory/draft.md: status "draft" is not in ${KEY}`);

    // Nothing left to send
    const before = commits();
    expect(await sync()).toContain('All other files already in sync (2 files)');
    expect(JSON.parse(await sync('--json')).message).toBe(
      'No files to sync - 2 already in sync - memory entries held back: 1'
    );
    expect(commits()).toBe(before);
  });

  it('commits and pushes a send whose only change is a removal', async () => {
    await configure('[unverified, verified]');
    await sync();
    const before = commits();
    await write(project, { '.fractary/codex/memory/sent.md': entry('deprecated') });

    const preview = await sync('--dry-run');
    expect(preview).toMatch(/→ delete\s+\.fractary\/codex\/memory\/sent\.md/);
    expect(preview).toContain('(to be removed from the codex repository)');
    expect(commits()).toBe(before);
    expect(sentFiles()).toContain(sent);

    const result = JSON.parse(await sync('--json'));
    expect(result).toMatchObject({
      status: 'success',
      pushed: true,
      files: [{ path: '.fractary/codex/memory/sent.md', operation: 'delete' }]
    });
    expect(commits()).toBe(before + 1);
    expect(inCodex('show', '--format=', '--name-status', 'main')).toBe(`D\t${sent}`);
  });

  it('stops on a value that is not a list of statuses, and sends nothing', async () => {
    await configure('verified');
    const before = commits();
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await sync();

    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.flat().join(' ')).toContain(`Invalid ${KEY}: "verified" is not a list`);
    expect(commits()).toBe(before);
  });
});
