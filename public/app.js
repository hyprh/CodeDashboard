const listEl = document.getElementById('list');
const terminalCwdEl = document.getElementById('terminalCwd');

let requirements = [];

async function fetchRequirements() {
  const res = await fetch('/api/requirements');
  requirements = await res.json();
  render();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function createRequirement(payload) {
  const res = await fetch('/api/requirements', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const error = await res.json();
    throw new Error(error.error || 'create failed');
  }
}

async function createPr(id) {
  const res = await fetch(`/api/requirements/${id}/create-pr`, { method: 'POST' });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(body.error || 'create pr failed');
  }
  alert(body.prUrl ? `PR created: ${body.prUrl}` : '命令执行完成，但未解析到 PR 链接');
  await fetchRequirements();
}

async function updateRequirement(id, status) {
  await fetch(`/api/requirements/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });
  await fetchRequirements();
}

async function deleteRequirement(id) {
  await fetch(`/api/requirements/${id}`, { method: 'DELETE' });
  await fetchRequirements();
}

function render() {
  terminalCwdEl.innerHTML = '<option value="">Dashboard 根目录</option>';

  if (!requirements.length) {
    listEl.innerHTML = '<p>暂无需求。</p>';
    return;
  }

  const repoPaths = new Set();

  listEl.innerHTML = requirements
    .map((item) => {
      repoPaths.add(item.repositoryPath);
      return `
      <article class="card">
        <div class="card-header">
          <strong>${escapeHtml(item.title)}</strong>
          <select data-id="${item.id}" class="status-select">
            <option value="todo" ${item.status === 'todo' ? 'selected' : ''}>todo</option>
            <option value="doing" ${item.status === 'doing' ? 'selected' : ''}>doing</option>
            <option value="done" ${item.status === 'done' ? 'selected' : ''}>done</option>
          </select>
        </div>
        <p>${escapeHtml(item.description || '')}</p>
        <div class="meta">repo: ${escapeHtml(item.repositoryPath)}</div>
        <div class="meta">branch: ${escapeHtml(item.branchName)}</div>
        <div class="meta">worktree: ${escapeHtml(item.worktreePath)}</div>
        ${item.prUrl ? `<div class="meta">PR: <a href="${escapeHtml(item.prUrl)}" target="_blank">${escapeHtml(item.prUrl)}</a></div>` : ''}
        <div class="cmd">${escapeHtml(item.openCommands.cursor)}</div>
        <div class="cmd">${escapeHtml(item.openCommands.vscode)}</div>
        <div class="row-actions">
          <button data-pr="${item.id}">一键创建 PR</button>
          <button data-delete="${item.id}">删除需求</button>
        </div>
      </article>
    `;
    })
    .join('');

  for (const repoPath of repoPaths) {
    const opt = document.createElement('option');
    opt.value = repoPath;
    opt.innerText = `仓库: ${repoPath}`;
    terminalCwdEl.appendChild(opt);
  }

  requirements.forEach((item) => {
    const opt = document.createElement('option');
    opt.value = item.worktreePath;
    opt.innerText = `worktree: ${item.title} (${item.worktreePath})`;
    terminalCwdEl.appendChild(opt);
  });

  document.querySelectorAll('.status-select').forEach((el) => {
    el.addEventListener('change', (e) => updateRequirement(el.dataset.id, e.target.value));
  });

  document.querySelectorAll('[data-delete]').forEach((el) => {
    el.addEventListener('click', () => deleteRequirement(el.dataset.delete));
  });

  document.querySelectorAll('[data-pr]').forEach((el) => {
    el.addEventListener('click', async () => {
      try {
        await createPr(el.dataset.pr);
      } catch (error) {
        alert(error.message);
      }
    });
  });
}

const form = document.getElementById('createForm');
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('title').value.trim();
  const description = document.getElementById('description').value.trim();
  const repositoryPath = document.getElementById('repositoryPath').value.trim();

  try {
    await createRequirement({ title, description, repositoryPath });
    form.reset();
    await fetchRequirements();
  } catch (error) {
    alert(error.message);
  }
});

const socket = io();
const term = new Terminal({
  convertEol: true,
  cursorBlink: true,
  theme: { background: '#0a0a0a' },
});
const fitAddon = new FitAddon.FitAddon();
term.loadAddon(fitAddon);
term.open(document.getElementById('terminal'));
fitAddon.fit();

term.onData((data) => socket.emit('terminal:input', data));
socket.on('terminal:data', (data) => term.write(data));
socket.on('terminal:exit', (code) => term.write(`\r\n[process exited: ${code}]\r\n`));

window.addEventListener('resize', () => {
  fitAddon.fit();
  socket.emit('terminal:resize', { cols: term.cols, rows: term.rows });
});

document.getElementById('startTerminal').addEventListener('click', () => {
  fitAddon.fit();
  term.clear();
  socket.emit('terminal:start', { cwd: terminalCwdEl.value });
  socket.emit('terminal:resize', { cols: term.cols, rows: term.rows });
});

fetchRequirements();
