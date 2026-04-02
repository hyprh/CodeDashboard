const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { v4: uuidv4 } = require('uuid');
const { execFile } = require('child_process');
const pty = require('node-pty');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const DASHBOARD_ROOT = process.cwd();
const DATA_FILE = path.join(DASHBOARD_ROOT, 'data', 'requirements.json');
const REMOTE_HOST = process.env.REMOTE_HOST || 'homerpan-21';
const CODEX_PR_COMMAND_TEMPLATE = process.env.CODEX_PR_COMMAND_TEMPLATE || '';

app.use(express.json());
app.use(express.static(path.join(DASHBOARD_ROOT, 'public')));

function loadRequirements() {
  if (!fs.existsSync(DATA_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function saveRequirements(items) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(items, null, 2));
}

function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr || error.message));
        return;
      }
      resolve((stdout || '').trim());
    });
  });
}

function runShellCommand(command, cwd) {
  return new Promise((resolve, reject) => {
    execFile('bash', ['-lc', command], { cwd, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`${error.message}\n${stderr || stdout}`.trim()));
        return;
      }
      resolve(`${stdout || ''}${stderr || ''}`.trim());
    });
  });
}

function sanitizeBranchTitle(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 32) || 'task';
}

function resolveRepositoryPath(repositoryPathInput) {
  const input = (repositoryPathInput || '').trim();
  if (!input) return DASHBOARD_ROOT;
  return path.isAbsolute(input) ? path.normalize(input) : path.resolve(DASHBOARD_ROOT, input);
}

function renderTemplate(template, context) {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => context[key] || '');
}

function extractPrUrl(output) {
  const match = output.match(/https:\/\/github\.com\/[^\s]+\/pull\/\d+/);
  return match ? match[0] : null;
}

async function assertGitRepository(repoPath) {
  if (!fs.existsSync(repoPath)) {
    throw new Error(`repository path does not exist: ${repoPath}`);
  }
  return runGit(['rev-parse', '--show-toplevel'], repoPath);
}

async function createWorktreeForRequirement(title, repositoryPath) {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const folderName = `${sanitizeBranchTitle(title)}-${suffix}`;
  const worktreesRoot = path.join(repositoryPath, '.ai-dashboard-worktrees');
  const worktreePath = path.join(worktreesRoot, folderName);
  const branchName = `req/${folderName}`;

  fs.mkdirSync(worktreesRoot, { recursive: true });
  await runGit(['worktree', 'add', '-b', branchName, worktreePath], repositoryPath);

  return {
    branchName,
    worktreePath,
    openCommands: {
      cursor: `open 'cursor://vscode-remote/ssh-remote+${REMOTE_HOST}${worktreePath}'`,
      vscode: `code --folder-uri "vscode-remote://ssh-remote+${REMOTE_HOST}${worktreePath}"`,
    },
  };
}

app.get('/api/requirements', (_, res) => {
  res.json(loadRequirements());
});

app.post('/api/requirements', async (req, res) => {
  const { title, description, repositoryPath: repositoryPathInput } = req.body;
  if (!title || typeof title !== 'string') {
    res.status(400).json({ error: 'title is required' });
    return;
  }

  const repositoryPath = resolveRepositoryPath(repositoryPathInput);

  try {
    const repositoryRoot = await assertGitRepository(repositoryPath);
    const items = loadRequirements();
    const worktreeInfo = await createWorktreeForRequirement(title, repositoryRoot);

    const item = {
      id: uuidv4(),
      title,
      description: description || '',
      status: 'todo',
      createdAt: new Date().toISOString(),
      repositoryPath: repositoryRoot,
      ...worktreeInfo,
    };

    items.unshift(item);
    saveRequirements(items);
    res.status(201).json(item);
  } catch (error) {
    res.status(400).json({ error: `repository/worktree create failed: ${error.message}` });
  }
});

app.post('/api/requirements/:id/create-pr', async (req, res) => {
  const items = loadRequirements();
  const idx = items.findIndex((i) => i.id === req.params.id);
  if (idx < 0) {
    res.status(404).json({ error: 'requirement not found' });
    return;
  }

  const item = items[idx];
  if (!CODEX_PR_COMMAND_TEMPLATE) {
    res.status(400).json({
      error: 'CODEX_PR_COMMAND_TEMPLATE is empty. Please configure it to run codex for add/commit/push/pr.',
    });
    return;
  }

  const command = renderTemplate(CODEX_PR_COMMAND_TEMPLATE, {
    title: item.title,
    description: item.description,
    branch_name: item.branchName,
    repository_path: item.repositoryPath,
    worktree_path: item.worktreePath,
  });

  try {
    const output = await runShellCommand(command, item.worktreePath);
    const prUrl = extractPrUrl(output);

    items[idx] = {
      ...item,
      prUrl: prUrl || item.prUrl || null,
      prCreatedAt: new Date().toISOString(),
      lastPrCommand: command,
      lastPrOutput: output.slice(-4000),
    };
    saveRequirements(items);

    res.json({
      ok: true,
      prUrl: items[idx].prUrl,
      output: items[idx].lastPrOutput,
      command,
    });
  } catch (error) {
    res.status(500).json({ error: `create pr failed: ${error.message}` });
  }
});

app.patch('/api/requirements/:id', (req, res) => {
  const { status, title, description } = req.body;
  const allowed = new Set(['todo', 'doing', 'done']);
  const items = loadRequirements();
  const idx = items.findIndex((i) => i.id === req.params.id);

  if (idx < 0) {
    res.status(404).json({ error: 'requirement not found' });
    return;
  }
  if (status && !allowed.has(status)) {
    res.status(400).json({ error: 'invalid status' });
    return;
  }

  items[idx] = {
    ...items[idx],
    status: status || items[idx].status,
    title: title ?? items[idx].title,
    description: description ?? items[idx].description,
  };
  saveRequirements(items);
  res.json(items[idx]);
});

app.delete('/api/requirements/:id', async (req, res) => {
  const items = loadRequirements();
  const idx = items.findIndex((i) => i.id === req.params.id);
  if (idx < 0) {
    res.status(404).json({ error: 'requirement not found' });
    return;
  }

  const item = items[idx];
  try {
    await runGit(['worktree', 'remove', '--force', item.worktreePath], item.repositoryPath || DASHBOARD_ROOT);
    await runGit(['branch', '-D', item.branchName], item.repositoryPath || DASHBOARD_ROOT);
  } catch (error) {
    console.warn(error.message);
  }

  items.splice(idx, 1);
  saveRequirements(items);
  res.status(204).send();
});

io.on('connection', (socket) => {
  let shell;

  socket.on('terminal:start', ({ cwd }) => {
    const allowedCwds = new Set([DASHBOARD_ROOT]);
    for (const item of loadRequirements()) {
      if (item.repositoryPath) allowedCwds.add(item.repositoryPath);
      if (item.worktreePath) allowedCwds.add(item.worktreePath);
    }

    const safeCwd = allowedCwds.has(cwd) ? cwd : DASHBOARD_ROOT;
    const shellPath = os.platform() === 'win32' ? 'powershell.exe' : process.env.SHELL || 'bash';

    shell = pty.spawn(shellPath, [], {
      name: 'xterm-color',
      cols: 120,
      rows: 32,
      cwd: safeCwd,
      env: process.env,
    });

    shell.onData((data) => socket.emit('terminal:data', data));
    shell.onExit(({ exitCode }) => socket.emit('terminal:exit', exitCode));
  });

  socket.on('terminal:input', (data) => {
    if (shell) shell.write(data);
  });

  socket.on('terminal:resize', ({ cols, rows }) => {
    if (shell) shell.resize(cols, rows);
  });

  socket.on('disconnect', () => {
    if (shell) shell.kill();
  });
});

app.get('/healthz', (_, res) => res.json({ ok: true }));

server.listen(PORT, () => {
  console.log(`Dashboard server running: http://localhost:${PORT}`);
});
