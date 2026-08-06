<#
  Science42 自动化项目启动器。
  使用 Codex Desktop 捆绑的 Node.js 与 pnpm，因此无需系统安装 npm。

  示例：
    .\science42.ps1 install
    .\science42.ps1 auth
    .\science42.ps1 run
#>
param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('install', 'auth', 'run', 'run-ws', 'test', 'monitor-ws', 'test-concurrency', 'test-ws-concurrency', 'split-questions')]
  [string]$Command
)

$runtimeRoot = 'C:\Users\ymt\.cache\codex-runtimes\codex-primary-runtime\dependencies'
$nodeBin = Join-Path $runtimeRoot 'node\bin'
$pnpm = Join-Path $runtimeRoot 'bin\fallback\pnpm.cmd'

if (!(Test-Path -LiteralPath (Join-Path $nodeBin 'node.exe')) -or !(Test-Path -LiteralPath $pnpm)) {
  throw 'Codex bundled Node.js/pnpm runtime was not found. Install Node.js LTS or reopen this project in Codex.'
}

$env:Path = "$nodeBin;$env:Path"
switch ($Command) {
  'install' { & $pnpm install; if ($LASTEXITCODE -eq 0) { & $pnpm run pw:install } }
  'auth'    { & $pnpm run auth:setup }
  'run'     { & $pnpm run run:dataset }
  'run-ws'  { & $pnpm run run:ws-dataset }
  'monitor-ws' { & $pnpm run monitor:ws }
  'test'    { & $pnpm run test:dataset }
  'test-concurrency' { & $pnpm run test:concurrency }
  'test-ws-concurrency' { & $pnpm run test:ws-concurrency }
  'split-questions' { & $pnpm run split:questions }
}

exit $LASTEXITCODE
