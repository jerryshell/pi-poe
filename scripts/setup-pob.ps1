# 把 PoB（Path of Building）集成装到 vendor/。
# 幂等：已装好的部分会跳过；上游语法补丁每次都会重新检查。
#
#   pwsh scripts/setup-pob.ps1
#   pwsh scripts/setup-pob.ps1 -SkipPobMcp
#   $env:HTTPS_PROXY="http://127.0.0.1:7890"; pwsh scripts/setup-pob.ps1   # 走代理

param(
  [switch]$SkipPobMcp
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$vendor = Join-Path $root "vendor"
New-Item -ItemType Directory -Force -Path $vendor | Out-Null

function Test-Command($name) {
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

function Get-ProxyArgs {
  $url = $env:HTTPS_PROXY
  if (-not $url) { $url = $env:HTTP_PROXY }
  if ($url) { return @{ Proxy = $url } }
  return @{}
}

Write-Host "==> 检查 LuaJIT" -ForegroundColor Cyan
$localLua = Join-Path $vendor "luajit/luajit.exe"
if (Test-Path $localLua) {
  $v = (& $localLua -v 2>&1 | Out-String).Trim()
  Write-Host "    便携版：$v"
} elseif (Test-Command "luajit") {
  $v = (& luajit -v 2>&1 | Out-String).Trim()
  Write-Host "    已安装：$v"
} else {
  Write-Host "    未找到，下载便携版到 vendor/luajit（管理员安装留给系统）"
  $msi = Join-Path $vendor "luajit.msi"
  $url = "https://github.com/DevelopersCommunity/cmake-luajit/releases/download/v2.1.19907/LuaJIT-2.1.19907-win64.msi"
  Invoke-WebRequest -Uri $url -OutFile $msi @(Get-ProxyArgs)
  $extract = Join-Path $vendor "luajit-extract"
  Start-Process msiexec -ArgumentList "/a `"$msi`" /qn TARGETDIR=`"$extract`"" -Wait
  New-Item -ItemType Directory -Force -Path (Join-Path $vendor "luajit") | Out-Null
  Copy-Item (Join-Path $extract "LuaJIT/bin/*") (Join-Path $vendor "luajit") -Force
  Remove-Item $msi, $extract -Recurse -Force
  if (-not (Test-Path $localLua)) { throw "LuaJIT 解包失败，没找到 vendor/luajit/luajit.exe。" }
  Write-Host "    已解包：$localLua"
}

Write-Host "==> 检查 PathOfBuilding（api-stdio 分支）" -ForegroundColor Cyan
$pob = Join-Path $vendor "PathOfBuilding"
$headless = Join-Path $pob "src/HeadlessWrapper.lua"
if (Test-Path $headless) {
  Write-Host "    已存在：$pob"
} else {
  if (-not (Test-Command "git")) { throw "需要 git。" }
  if (Test-Path $pob) { throw "$pob 已存在但没有 src/HeadlessWrapper.lua。删掉它，或把 POB_FORK_PATH 指到另一个目录。" }
  git clone --depth 1 -b api-stdio https://github.com/charleslucas/PathOfBuilding $pob
  if (-not (Test-Path $headless)) { throw "克隆完成但没找到 HeadlessWrapper.lua，检查分支。" }
}

Write-Host "==> 打上游语法补丁（v2.69.0 合并残留的 JS 语法）" -ForegroundColor Cyan
if (Test-Command "node") {
  node (Join-Path $PSScriptRoot "patch-pob.mjs") $pob
} else {
  Write-Warning "没有 node，跳过补丁；PoB 可能无法启动。"
}

if (-not $SkipPobMcp) {
  Write-Host "==> 检查 pob-mcp" -ForegroundColor Cyan
  $mcp = Join-Path $vendor "pob-mcp"
  $entry = Join-Path $mcp "build/index.js"
  if (Test-Path $entry) {
    Write-Host "    已构建：$entry"
  } else {
    if (-not (Test-Command "git")) { throw "需要 git。" }
    if (-not (Test-Path $mcp)) {
      git clone --depth 1 https://github.com/charleslucas/pob-mcp $mcp
    }
    Push-Location $mcp
    try {
      npm install --no-audit --no-fund
      npm run build
    } finally {
      Pop-Location
    }
    if (-not (Test-Path $entry)) { throw "构建后仍没有 build/index.js。" }
  }
}

Write-Host ""
Write-Host "==> 下一步" -ForegroundColor Green
Write-Host "1) 确认 .pi/mcp.json 里的 POB_FORK_PATH 指向 .../vendor/PathOfBuilding/src，POB_CMD 指向 luajit.exe"
Write-Host "2) bun cli.ts pob    # 应显示「就绪」"
Write-Host "3) 在项目里启动 pi，信任项目后 /mcp 查看连接"
Write-Host ""
Write-Host "注意：这两个仓库都是第三方 fork，不是 GGG 官方工具。用之前自己过一眼代码。" -ForegroundColor Yellow
