# Science42 AdvancedResearch 自动化采集脚本

 **Playwright 自动化项目**，：它保存登录态、用独立 Node 进程批量操作 Science42，并把采集结果与失败证据写入本地文件。

项目启动器会把可写数据全部固定在当前 D 盘项目目录：`.playwright-browsers/`、`.pnpm-store/`、`.tmp/`、`shared/auth/.auth/` 和 `results/`

## 它做什么

- 覆盖附件中的 30 个 2026 年问题关键词；
- 每个关键词从概念边界、定量模型、数据实验、AI/机理融合、验证与风险五个角度生成 5 条详细问题，共 **150 条**；
- 默认在当前聊天中提问，但会以本次新增用户消息为锚点，只保存其后的 assistant 原始回答；每题确认 `AdvancedResearch` 模式、填入问题、发送、等待流式回答稳定；
- 每条成功问答立即追加至 JSONL，单题失败记录错误 JSONL 与页面截图；
- 默认严格串行（同时在途请求数为 1），且每题完成后额外等待 5 秒；检索轮次、文献调取和“生成中”文本不会被误判为完成。出现未确认完成、超时或页面异常时安全停止，不会继续堆积请求；
- 不读取或绕过验证码。首次登录时脚本仅填写 `.env` 中的账号密码，滑块、验证码和最终登录由你在显示的浏览器中完成。

## 首次安装与登录

当前 Windows 环境没有全局 npm。请用项目附带启动器

```powershell
.\science42.ps1 install
Copy-Item .env.example .env
```

若系统策略禁止 `.ps1`，改用不受执行策略影响的 CMD 启动器：

```powershell
.\science42.cmd install
```

可选地编辑 `.env` 填写 `SCIENCE42_USER` 与 `SCIENCE42_PASSWORD`；留空时可在随后打开的浏览器中手动填写。然后运行：

```powershell
.\science42.ps1 auth
```

使用 CMD 启动器时对应为 `.\science42.cmd auth`；后续 `run` 与 `test` 同理。

浏览器会打开并填入账号密码。完成验证码和登录后，脚本会把登录态保存到 `shared/auth/.auth/`。

## 批量执行

```powershell
.\science42.ps1 run
```

## 对话流程回归测试

覆盖飞行器、材料、航空发动机、机器人零部件四个研究入口，以及公共资产库、设备数据中心、新建任务、机械臂、航空航天、芯片设计、机器人、无人车和 3D 打印机的侧边栏导航。

先按“首次安装与登录”保存登录态；若登录态文件不在默认位置，可在当前 PowerShell 会话指定：

```powershell
$env:XIMUALPHA_STORAGE_STATE = '.auth/user.json'
pnpm run test:chat-workflows
```

飞行器与材料用例会发送测试消息，并以出现新的非空输出作为通过条件。AI 服务响应最长等待 120 秒，失败时自动重试一次。

或以 Playwright 测试形式运行：

```powershell
.\science42.ps1 test
```

调试时在 `.env` 中设 `HEADLESS=false`；先跑少量题目可设 `QUESTION_LIMIT=1`。

## 输出与恢复

每次运行会在 `results/advanced-research/` 写入：

- `science42-advanced-research-*.jsonl`：成功问答原文与主题元数据；
- `science42-advanced-research-errors-*.jsonl`：失败题与原因；
- `*.manifest.json`：本次运行摘要；
- `failure-*.png`：失败时的页面截图。

单行数据结构如下：

```json
{"messages":[{"role":"user","content":"..."},{"role":"assistant","content":"..."}],"metadata":{"id":"01-1","topic":"...","variant":1}}
```

对于长任务，建议让单次 Node 进程完成全部 150 条。若中途退出，保留已生成的 JSONL，并在 `.env` 设置 `DATASET_OUTPUT_FILE` 为该文件路径；重新运行会跳过其中已成功的题目。默认结果文件名使用时间戳，因此新进程不会意外覆盖旧数据。

默认配置会持续重试尚未写入 JSONL 的题目，直到 150 条都成功保存：回答达到最小有效长度并稳定后立即保存，不会等待页面移除“研究中”标签；首段回答最长等待 2 分钟，超时或页面临时故障后会重载页面、重新新建对话并以指数退避补试。只有登录失效或验证码遮罩等需要人工处理的错误才会停止。若要限制诊断任务的重试，请在 `.env` 中设置 `MAX_ATTEMPTS_PER_QUESTION` 或 `RECOVERY_ROUNDS` 为正整数。

## 并发能力测试

正式采集停止后，可运行 ` .\science42.cmd test-concurrency`，脚本会在彼此隔离的新对话中依次测试 1、2、3、4 个同时请求，并将每档成功率、首段回答延迟和建议最大并发数写入 `results/advanced-research/concurrency-test-*.json`。正式采集运行中测试会默认拒绝启动，防止抢占平台队列；只有明确设置 `ALLOW_CONCURRENT_TEST_WITH_RUNNER=true` 才会绕过保护。

旧版 [浏览器控制台脚本](./science42_advanced_research_dataset.user.js) 仍保留作为无 Node 环境时的备用方案；日常请优先使用本 Playwright 项目。
