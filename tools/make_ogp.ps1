# 共有用画像（site/ogp.png）を tools/ogp.html から作り直す
# 使い方：PowerShell で  .\tools\make_ogp.ps1
$root = Split-Path -Parent $PSScriptRoot
$html = Join-Path $PSScriptRoot "ogp.html"
$out = Join-Path $root "site\ogp.png"
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$prof = Join-Path $env:TEMP "ogp-edge-profile"
& $edge --headless=new --user-data-dir="$prof" --no-first-run --disable-gpu --hide-scrollbars --force-device-scale-factor=1 `
  --window-size=1200,630 --virtual-time-budget=8000 `
  --screenshot="$out" ("file:///" + ($html -replace '\\', '/'))
# Edge は画像を書き終える前に戻ることがあるので、できるまで待つ
for ($i = 0; $i -lt 30 -and -not (Test-Path $out); $i++) { Start-Sleep -Milliseconds 500 }
Write-Output "wrote $out"
