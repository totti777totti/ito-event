# ホーム画面用アイコン（site/icon-192.png, icon-512.png, apple-touch-icon.png）を tools/icon.html から作る
# 使い方：PowerShell で  .\tools\make_icons.ps1
$root = Split-Path -Parent $PSScriptRoot
$html = "file:///" + ((Join-Path $PSScriptRoot "icon.html") -replace '\\', '/')
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
# 512px を描いてから縮小する（小さい窓では headless の表示が崩れるため）
$big = Join-Path $root "site\icon-512.png"
if (Test-Path $big) { Remove-Item $big }
$prof = Join-Path $env:TEMP "icon-edge-profile"
& $edge --headless=new --user-data-dir="$prof" --no-first-run --disable-gpu --hide-scrollbars --force-device-scale-factor=1 `
  --window-size=512,512 --screenshot="$big" $html
for ($i = 0; $i -lt 30 -and -not (Test-Path $big); $i++) { Start-Sleep -Milliseconds 500 }
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile($big)
foreach ($s in @(@(192, "icon-192.png"), @(180, "apple-touch-icon.png"))) {
  $bmp = New-Object System.Drawing.Bitmap $s[0], $s[0]
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($src, 0, 0, $s[0], $s[0])
  $bmp.Save((Join-Path $root ("site\" + $s[1])), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
$src.Dispose()
Write-Output "wrote icons"
