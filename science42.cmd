@echo off
setlocal
set "WORKSPACE=%~dp0"
set "RUNTIME_ROOT=C:\Users\ymt\.cache\codex-runtimes\codex-primary-runtime\dependencies"
set "PATH=%RUNTIME_ROOT%\node\bin;%PATH%"
set "PNPM=%RUNTIME_ROOT%\bin\fallback\pnpm.cmd"
rem Use the already-installed Playwright Chromium in the user's standard C: cache.
rem Dataset files, authentication state, temporary files and pnpm store stay in this workspace on D:.
set "PLAYWRIGHT_BROWSERS_PATH=%LOCALAPPDATA%\ms-playwright"
set "PNPM_STORE_DIR=%WORKSPACE%.pnpm-store"
set "TEMP=%WORKSPACE%.tmp"
set "TMP=%WORKSPACE%.tmp"

if not exist "%PNPM_STORE_DIR%" mkdir "%PNPM_STORE_DIR%"
if not exist "%TEMP%" mkdir "%TEMP%"

if not exist "%RUNTIME_ROOT%\node\bin\node.exe" (
  echo Codex bundled Node.js runtime was not found.
  exit /b 1
)
if not exist "%PNPM%" (
  echo Codex bundled pnpm runtime was not found.
  exit /b 1
)

if /I "%~1"=="install" (
  call "%PNPM%" install --store-dir "%PNPM_STORE_DIR%"
  if errorlevel 1 exit /b %errorlevel%
  call "%PNPM%" run pw:install
  exit /b %errorlevel%
)
if /I "%~1"=="auth" (
  call "%PNPM%" run auth:setup
  exit /b %errorlevel%
)
if /I "%~1"=="run" (
  call "%PNPM%" run run:dataset
  exit /b %errorlevel%
)
if /I "%~1"=="run-ws" (
  call "%PNPM%" run run:ws-dataset
  exit /b %errorlevel%
)
if /I "%~1"=="test" (
  call "%PNPM%" run test:dataset
  exit /b %errorlevel%
)
if /I "%~1"=="monitor" (
  call "%PNPM%" run monitor
  exit /b %errorlevel%
)
if /I "%~1"=="monitor-ws" (
  call "%PNPM%" run monitor:ws
  exit /b %errorlevel%
)
if /I "%~1"=="test-concurrency" (
  call "%PNPM%" run test:concurrency
  exit /b %errorlevel%
)
if /I "%~1"=="test-ws-concurrency" (
  call "%PNPM%" run test:ws-concurrency
  exit /b %errorlevel%
)
if /I "%~1"=="rebuild-screenshots" (
  call "%PNPM%" run screenshots:rebuild
  exit /b %errorlevel%
)
if /I "%~1"=="split-questions" (
  call "%PNPM%" run split:questions
  exit /b %errorlevel%
)

echo Usage: science42.cmd ^<install^|auth^|run^|run-ws^|test^|monitor^|monitor-ws^|test-concurrency^|test-ws-concurrency^|rebuild-screenshots^|split-questions^>
exit /b 2
