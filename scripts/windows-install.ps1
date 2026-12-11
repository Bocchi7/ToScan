param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('Install', 'Uninstall')]
  [string]$Action
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root
$launcher = Join-Path $root 'scripts\start-local.mjs'
$stamp = Join-Path $root '.toscan-install.json'

function Get-Workbench {
  $processes = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'")
  $processes | Where-Object { $_.CommandLine -like "*scripts\start-local.mjs*" }
}

function Test-WorkbenchPort {
  $client = [Net.Sockets.TcpClient]::new()
  try {
    $connection = $client.BeginConnect('127.0.0.1', 5173, $null, $null)
    if (!$connection.AsyncWaitHandle.WaitOne(2000)) { return $false }
    $client.EndConnect($connection)
    return $true
  } catch {
    $failure = $_.Exception.GetBaseException()
    if ($failure -is [Net.Sockets.SocketException] -and $failure.SocketErrorCode -eq 'ConnectionRefused') {
      return $false
    }
    return $false
  } finally {
    $client.Dispose()
  }
}

function Get-InstallFingerprint {
  $inputs = @('package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts',
    'vite.extension.config.ts', 'web', 'extension', 'src', 'config', 'scripts\windows-install.ps1')
  $files = Get-ChildItem -LiteralPath $inputs -Recurse | Where-Object { !$_.PSIsContainer } | Sort-Object FullName
  $hashes = foreach ($file in $files) {
    $stream = [IO.File]::OpenRead($file.FullName)
    try {
      [BitConverter]::ToString($sha.ComputeHash($stream)) + ' ' + $file.FullName.Substring($root.Length)
    } finally {
      $stream.Dispose()
    }
  }
  return $hashes -join '|'
}

function Invoke-Step([string]$program, [string[]]$arguments) {
  & $program @arguments
  if ($LASTEXITCODE -ne 0) {
    throw "安装步骤失败，退出码 $LASTEXITCODE。请查看上方错误，处理后可再次双击安装脚本。"
  }
}

# Serialize install and uninstall for the same directory while they modify build output.
$sha = [Security.Cryptography.SHA256]::Create()
$pathHash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($root.ToUpperInvariant())))
$mutex = [Threading.Mutex]::new($false, "Local\ToScan-$pathHash")
$locked = $false
try {
  try { $locked = $mutex.WaitOne(0) }
  catch [Threading.AbandonedMutexException] { $locked = $true }
  if (!$locked) { throw '本目录正在安装或卸载 ToScan，请等当前操作完成。' }
  $running = @(Get-Workbench)

  if ($Action -eq 'Uninstall') {
    foreach ($workbench in $running) {
      $process = Get-Process -Id $workbench.ProcessId -ErrorAction SilentlyContinue
      if ($process) {
        Stop-Process -InputObject $process
        if (!$process.WaitForExit(5000)) { throw 'ToScan 服务尚未退出，请关闭启动窗口后重试。' }
      }
    }

    if (Test-WorkbenchPort) {
      throw '端口 5173 仍在使用。请先关闭占用该端口的程序，再运行卸载。'
    }
    foreach ($relativePath in @('dist\web', 'dist\extension', 'node_modules')) {
      $path = [IO.Path]::GetFullPath((Join-Path $root $relativePath))
      if (!$path.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw '卸载路径超出项目目录。'
      }
      foreach ($candidate in @($path, [IO.Path]::GetDirectoryName($path))) {
        $item = Get-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
          throw "卸载路径包含目录链接，请先检查 $candidate。"
        }
      }
      if ([IO.Directory]::Exists($path)) {
        [IO.Directory]::Delete($path, $true)
      }
    }
    [IO.File]::Delete($stamp)
    Write-Host 'ToScan 已卸载。项目源码和模型配置已保留。'
    exit 0
  }

  $fingerprint = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes((Get-InstallFingerprint))))
  $ready = (Test-Path -LiteralPath $stamp -PathType Leaf) -and
    ([IO.File]::ReadAllText($stamp).Trim() -eq $fingerprint) -and
    (Test-Path -LiteralPath 'node_modules\playwright\cli.js' -PathType Leaf) -and
    (Test-Path -LiteralPath 'dist\web\index.html' -PathType Leaf) -and
    (Test-Path -LiteralPath 'dist\extension\manifest.json' -PathType Leaf)

  if ($ready) {
    Write-Host '当前版本已安装，跳过依赖安装和构建。'
    if ($running.Count -and (Test-WorkbenchPort)) { exit 2 }
  }
  if ($running.Count -or (Test-WorkbenchPort)) {
    throw '工作台端口 5173 正在使用。请关闭 ToScan 启动窗口后再安装。'
  }
  if ($ready) { exit 0 }

  [IO.File]::Delete($stamp)
  Write-Host '[1/4] 安装项目依赖…'
  Invoke-Step 'npm.cmd' @('ci', '--include=dev')
  Write-Host '[2/4] 准备协议读取所需的 Chromium…'
  Invoke-Step 'node.exe' @('node_modules\playwright\cli.js', 'install', 'chromium')
  Write-Host '[3/4] 构建网页工作台…'
  Invoke-Step 'npm.cmd' @('run', 'build')
  Write-Host '[4/4] 构建 Chrome 扩展…'
  $env:VITE_TOSCAN_WEB_URL = 'http://127.0.0.1:5173'
  Invoke-Step 'npm.cmd' @('run', 'build:extension')
  [IO.File]::WriteAllText($stamp, $fingerprint)
  Write-Host '安装完成。以后可双击 Start-ToScan.cmd 打开工作台。'
  Write-Host 'Chrome 扩展位于 dist\extension，可在 Chrome 扩展管理页加载。'
  exit 0
} catch {
  Write-Host $_.Exception.Message
  exit 1
} finally {
  if ($locked) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
  $sha.Dispose()
}
