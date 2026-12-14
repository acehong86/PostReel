param(
  [string]$Repo = "acehong86/PostReel",
  [string]$Notes = "안정성 개선 및 기능 업데이트"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

$keyPath = "C:\Users\홍성동\.tauri\postreel.key"
if (-not (Test-Path $keyPath)) {
  throw "서명 비밀키를 찾을 수 없습니다: $keyPath"
}

$conf = Get-Content "$root\src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
$version = $conf.version
$tag = "v$version"

Write-Host "=== PostReel $tag 서명 빌드 시작 ===" -ForegroundColor Cyan
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content $keyPath -Raw)
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""

npm run tauri build
if ($LASTEXITCODE -ne 0) { throw "tauri build 실패" }

$nsisDir = "$root\src-tauri\target\release\bundle\nsis"
$exeFile = Get-ChildItem $nsisDir -Filter "*$version*-setup.exe" | Select-Object -First 1
$sigFile = Get-ChildItem $nsisDir -Filter "*$version*-setup.exe.sig" | Select-Object -First 1
if (-not $exeFile -or -not $sigFile) {
  throw "NSIS 설치파일 또는 .sig 서명 파일을 찾을 수 없습니다."
}

$sigText = (Get-Content $sigFile.FullName -Raw).Trim()
$pubDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$downloadUrl = "https://github.com/$Repo/releases/download/$tag/$($exeFile.Name)"

$latestJson = @{
  version   = $version
  notes     = $Notes
  pub_date  = $pubDate
  platforms = @{
    "windows-x86_64" = @{
      signature = $sigText
      url       = $downloadUrl
    }
  }
} | ConvertTo-Json -Depth 5

$latestPath = "$nsisDir\latest.json"
[System.IO.File]::WriteAllText($latestPath, $latestJson, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "=== latest.json 생성 완료: $latestPath ===" -ForegroundColor Green

if (Get-Command gh -ErrorAction SilentlyContinue) {
  Write-Host "GitHub Release ($Repo / $tag) 업로드 중..." -ForegroundColor Cyan
  gh release create $tag $exeFile.FullName $sigFile.FullName $latestPath --repo $Repo --title "PostReel $tag" --notes $Notes
  if ($LASTEXITCODE -eq 0) {
    Write-Host "=== GitHub Release 배포 완료! ===" -ForegroundColor Green
  } else {
    Write-Warning "gh release create 실패 — 저장소($Repo)가 아직 없다면 먼저 'gh repo create $Repo --public'으로 생성해 주세요."
  }
} else {
  Write-Host "gh CLI가 없어 수동 업로드가 필요합니다. 아래 3개 파일을 GitHub Releases($tag)에 올려주세요:"
  Write-Host " - $($exeFile.FullName)"
  Write-Host " - $($sigFile.FullName)"
  Write-Host " - $latestPath"
}
