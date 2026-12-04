<#
.SYNOPSIS
  一键启动「电子斗蛐蛐：2D 战术坦克竞技场」离线局域网对战服务器。
.PARAMETER Port
  监听端口（默认 3000）。
.PARAMETER Workbench
  启动后自动打开坦克编程工作台（/）而非大屏观战页（/arena.html）。
.PARAMETER NoBrowser
  仅启动服务器，不自动打开浏览器。
#>
[CmdletBinding()]
param(
  [ValidateRange(1, 65535)]
  [int]$Port = 3000,
  [switch]$Workbench,
  [switch]$NoBrowser
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {
  # Ignore non-interactive host encoding restrictions.
}

$repoRoot = $PSScriptRoot
$entryScript = Join-Path $repoRoot 'src\server\main.js'
if (-not (Test-Path -LiteralPath $entryScript)) {
  Write-Error "未找到服务端入口脚本：$entryScript"
  exit 1
}

function Resolve-NodeExecutable {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) {
    return $cmd.Source
  }
  $candidates = @(
    'C:\Dev\Node\node.exe',
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )
  foreach ($path in $candidates) {
    if ($path -and (Test-Path -LiteralPath $path)) {
      return $path
    }
  }
  return $null
}

$nodeExe = Resolve-NodeExecutable
if (-not $nodeExe) {
  Write-Host '[错误] 未检测到 Node.js（需要 Node.js >= 20.0.0）。' -ForegroundColor Red
  Write-Host '请将 node.exe 加入 PATH，或确认 C:\Dev\Node\node.exe 存在后重试。' -ForegroundColor Yellow
  exit 1
}

$nodeVer = (& $nodeExe -v 2>$null)
$lanIps = @()
try {
  $lanIps = @(
    Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object {
        $_.IPAddress -notlike '127.*' -and
        $_.IPAddress -notlike '169.254.*' -and
        $_.IPAddress -notlike '198.18.*' -and
        $_.IPAddress -notlike '198.19.*' -and
        $_.InterfaceAlias -notmatch 'vEthernet|WSL|Hyper-V|VMware|VirtualBox|Loopback|Tailscale'
      } |
      Select-Object -ExpandProperty IPAddress -Unique
  )
} catch {
  $lanIps = @()
}

$localArenaUrl = "http://127.0.0.1:$Port/arena.html"
$localWorkbenchUrl = "http://127.0.0.1:$Port/"
$openTargetUrl = if ($Workbench) { $localWorkbenchUrl } else { $localArenaUrl }

Write-Host '====================================================================' -ForegroundColor Cyan
Write-Host '  电子斗蛐蛐：2D 战术坦克竞技场 (Tank Cricket Arena)' -ForegroundColor White
Write-Host '  100% 离线零依赖 · 包豪斯桌面美学 · 真实坦克独立炮塔 · 主机账户持久化' -ForegroundColor Gray
Write-Host '====================================================================' -ForegroundColor Cyan
Write-Host "  Node 运行时 : $nodeExe ($nodeVer)"
Write-Host "  大屏观战页  : $localArenaUrl" -ForegroundColor Green
Write-Host "  坦克工作台  : $localWorkbenchUrl" -ForegroundColor Green
foreach ($ip in $lanIps) {
  Write-Host "  局域网观战  : http://${ip}:$Port/arena.html" -ForegroundColor Yellow
  Write-Host "  局域网工作台: http://${ip}:$Port/" -ForegroundColor Yellow
}
Write-Host '--------------------------------------------------------------------' -ForegroundColor DarkGray
if ($NoBrowser) {
  Write-Host '  已启用 -NoBrowser：仅启动服务器。按 Ctrl+C 停止服务。'
} else {
  Write-Host "  服务器就绪后将自动打开：$openTargetUrl（按 Ctrl+C 停止服务）"
}
Write-Host '====================================================================' -ForegroundColor Cyan
Write-Host ''

if (-not $NoBrowser) {
  $probeScript = @"
`$port = $Port
`$url = '$openTargetUrl'
for (`$i = 0; `$i -lt 50; `$i++) {
  try {
    `$client = New-Object System.Net.Sockets.TcpClient
    `$client.Connect('127.0.0.1', `$port)
    `$client.Close()
    Start-Process `$url
    break
  } catch {
    Start-Sleep -Milliseconds 200
  }
}
"@
  $shellExe = if (Get-Command pwsh -ErrorAction SilentlyContinue) { 'pwsh' } else { 'powershell' }
  Start-Process -FilePath $shellExe -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-Command', $probeScript) | Out-Null
}

$env:PORT = [string]$Port
Push-Location -LiteralPath $repoRoot
try {
  & $nodeExe $entryScript
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
