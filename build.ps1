$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ge 7) {
    $PSNativeCommandUseErrorActionPreference = $true
}

Write-Host "==> 1/3 Building Material 3 Expressive frontend into web/dist..." -ForegroundColor Green
Push-Location frontend
try {
    pnpm build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

Write-Host "==> 2/3 Running Go race tests and frontend crypto unit tests..." -ForegroundColor Green
go test -race ./...
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Push-Location frontend
try {
    pnpm test
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

Write-Host "==> 3/3 Building single self-contained Go binary (star-message.exe)..." -ForegroundColor Green
go build -trimpath -ldflags="-s -w" -o star-message.exe ./cmd/star-message
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`nDone! Run .\star-message.exe -addr :8443" -ForegroundColor Cyan
