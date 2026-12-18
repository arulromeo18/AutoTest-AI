@echo off
setlocal
cd /d "%~dp0"
title AutoTest AI
node -e "process.exit(Number(process.versions.node.split('.')[0])>=24?0:1)" 2>nul
if errorlevel 1 (
  echo Install Node.js 24 or newer to start AutoTest AI.
  pause
  exit /b 1
)
node -e "const p=require('./package.json'); for(const name of Object.keys({...p.dependencies,...p.devDependencies})) if(!require('node:fs').existsSync('node_modules/'+name+'/package.json')) process.exit(1)" 2>nul
if errorlevel 1 (
  call npm.cmd ci --include=dev --ignore-scripts --no-audit --no-fund
  if errorlevel 1 goto failed
)
call npm.cmd run build -- --logLevel error
if errorlevel 1 goto failed
node --env-file-if-exists=.env server/index.mjs --open
if errorlevel 1 goto failed
exit /b 0
:failed
echo AutoTest AI could not start. See the message above.
pause
exit /b 1
