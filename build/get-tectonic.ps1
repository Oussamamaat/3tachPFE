# Downloads Tectonic 0.17.0 into bin/ and refuses it unless the exe matches the pinned hash.
$ErrorActionPreference = 'Stop'
$url = 'https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-pc-windows-msvc.zip'
$sha = '99ffcfdbf1ebf8bdda9e791942e3d06aedb12463fddc33f07de6f5211c8bf08d'
$tmp = Join-Path ([IO.Path]::GetTempPath()) 'tectonic-dl'
New-Item -ItemType Directory -Force $tmp | Out-Null
Invoke-WebRequest $url -OutFile "$tmp/t.zip"
Expand-Archive "$tmp/t.zip" -DestinationPath $tmp -Force
$got = (Get-FileHash "$tmp/tectonic.exe" -Algorithm SHA256).Hash.ToLower()
if ($got -ne $sha) { throw "tectonic.exe hash mismatch: $got" }
New-Item -ItemType Directory -Force bin | Out-Null
Copy-Item "$tmp/tectonic.exe" bin/tectonic.exe -Force
Write-Host "tectonic ok ($sha)"
