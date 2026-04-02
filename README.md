# CodeDashboard

一个面向 AI coding 需求的轻量 dashboard，核心能力是：**创建需求时自动创建 Git worktree，并直接给出 Cursor / VS Code Remote 的打开命令**。

## 功能清单

- 启动一个 Node.js Server，提供 Web 页面。
- 需求管理（尽量简单）：
  - 创建需求
  - 删除需求
  - 状态切换（todo / doing / done）
- 创建需求时自动：
  - 指定目标仓库路径（不填则默认当前 dashboard 所在仓库）
  - 校验目标路径是否为 Git 仓库
  - 在目标仓库下创建随机目录 worktree：`<repo>/.ai-dashboard-worktrees/<slug-random>`
  - 创建对应分支（`req/<slug-random>`）
  - 生成可直接复制的命令：
    - `open 'cursor://vscode-remote/ssh-remote+<host><worktree_path>'`
    - `code --folder-uri "vscode-remote://ssh-remote+<host><worktree_path>"`
- 支持「一键创建 PR」：
  - 点击按钮后在对应 worktree 调用 Codex 命令模板
  - 让 Codex 执行 `git add` / `git commit` / `git push` / 提 PR
  - 自动从输出里提取 PR 链接并写回 dashboard
- 内置 Web Terminal：
  - 可以选择 dashboard 根目录、目标仓库目录或某个需求 worktree 作为 cwd
  - 在页面里直接执行命令

## 快速启动

```bash
npm install
npm start
```

默认访问：`http://localhost:3000`

## 环境变量

- `PORT`：服务端口，默认 `3000`
- `REMOTE_HOST`：生成远程 URI 时的 SSH host，默认 `homerpan-21`
- `CODEX_PR_COMMAND_TEMPLATE`：一键 PR 执行模板（必填，未配置会报错）

### `CODEX_PR_COMMAND_TEMPLATE` 示例

```bash
export CODEX_PR_COMMAND_TEMPLATE='codex exec "请在当前仓库执行：git add -A && git commit -m \"feat: {{title}}\" && git push -u origin {{branch_name}}，然后向主仓库发起 PR，输出 PR 链接"'
```

> 模板变量：`{{title}}`、`{{description}}`、`{{branch_name}}`、`{{repository_path}}`、`{{worktree_path}}`

## API 示例

创建需求（指定仓库路径）：

```bash
curl -X POST http://localhost:3000/api/requirements \
  -H 'Content-Type: application/json' \
  -d '{
    "title": "接入登录",
    "description": "先做最小闭环",
    "repositoryPath": "/path/to/your/repo"
  }'
```

一键创建 PR：

```bash
curl -X POST http://localhost:3000/api/requirements/<id>/create-pr
```

## 实现说明（对应你的需求）

1. **Server + Web 页面**
   - `server.js` 提供 API 和静态页面。
   - `public/` 下是前端 UI 与 terminal 页面。

2. **需求 CRUD + 状态管理（简化）**
   - 数据存放在 `data/requirements.json`。
   - API：
     - `GET /api/requirements`
     - `POST /api/requirements`
     - `PATCH /api/requirements/:id`
     - `DELETE /api/requirements/:id`

3. **创建需求自动建 worktree（重点）**
   - 创建前先执行 `git rev-parse --show-toplevel` 校验仓库。
   - 创建时执行：`git worktree add -b <branch> <path>`。
   - UI 中会展示 Cursor / VS Code Remote 打开命令。

4. **一键 PR 自动化**
   - 新增 `POST /api/requirements/:id/create-pr`。
   - 在需求 worktree 执行 `CODEX_PR_COMMAND_TEMPLATE`。
   - 自动提取 `https://github.com/.../pull/<number>` 并回写到需求。

5. **页面内 terminal**
   - 使用 `xterm.js + socket.io + node-pty`。
   - 支持输入、输出、窗口 resize、可切换 cwd。
