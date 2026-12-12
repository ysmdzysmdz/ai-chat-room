# chatgpt-debug-start.ps1 —— 以 CDP 调试模式启动 ChatGPT 桌面端（MSIX 包 OpenAI.Codex）
# 由 ai-chat-room 的「ChatGPT 原会话」功能自动调用；也可手动运行：
#   powershell -ExecutionPolicy Bypass -File server\chatgpt-debug-start.ps1
# 注意：默认会结束所有正在运行的 ChatGPT 进程（MSIX 单实例应用只有旧进程
#       全部退出后，新的调试端口参数才生效），进行中的生成会被中断。

param([switch]$NoKill)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

# 1) 定位最新安装的桌面端
$pkg = Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object -Property Version | Select-Object -Last 1
if (-not $pkg) { [Console]::Error.WriteLine('APPX-NOT-FOUND: 未找到 OpenAI.Codex 包，请先安装 ChatGPT 桌面端'); exit 2 }
$exe = Join-Path $pkg.InstallLocation 'app\ChatGPT.exe'
if (-not (Test-Path $exe)) { [Console]::Error.WriteLine('EXE-NOT-FOUND: ' + $exe); exit 2 }

# 2) 结束已有实例（从开始菜单打开的应用不会继承任何命令行参数）
if (-not $NoKill) {
    $old = Get-Process -Name ChatGPT -ErrorAction SilentlyContinue
    if ($old) {
        $old | Stop-Process -Force
        Start-Sleep -Seconds 2
    }
}

# 3) 带 Chromium 调试端口启动（该应用是 Chromium 打包，不是 WebView2）
Start-Process -FilePath $exe -ArgumentList '--remote-debugging-port=9222', '--remote-allow-origins=*'

# 4) 验证调试端口（最多 15 秒）
$version = $null
foreach ($i in 1..30) {
    Start-Sleep -Milliseconds 500
    try { $version = Invoke-RestMethod 'http://127.0.0.1:9222/json/version' -TimeoutSec 2; break } catch {}
}
if ($version) {
    Write-Output ('CDP-READY: ' + $version.Browser)
    exit 0
}
[Console]::Error.WriteLine('CDP-NOT-READY: 15 秒内未检测到 9222 调试端口；若应用弹出了登录或更新对话框，请处理后重试')
exit 1
