@echo off
setlocal
cd /d "%~dp0"
cd /d "%~dp0.."

where go >nul 2>nul
if errorlevel 1 (
    echo Go not found in PATH.
    pause
    exit /b 1
)

if not exist bin mkdir bin

set "GO_FILES="
for %%F in (*.go) do set "GO_FILES=!GO_FILES! %%F"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$files = Get-ChildItem -LiteralPath '%CD%' -Filter '*.go' | ForEach-Object FullName; if ($files) { gofmt -w $files }"
if errorlevel 1 (
    echo gofmt failed.
    pause
    exit /b 1
)

echo Running tests...
go test ./...
if errorlevel 1 (
    echo Tests failed. Build stopped.
    pause
    exit /b 1
)

echo Building Windows amd64...
set GOOS=windows
set GOARCH=amd64
go build -o "bin\model-price-collector-windows-amd64.exe" .
if errorlevel 1 (
    echo Windows build failed.
    pause
    exit /b 1
)

echo Building Linux amd64...
set GOOS=linux
set GOARCH=amd64
go build -o "bin\model-price-collector-linux-amd64" .
if errorlevel 1 (
    echo Linux build failed.
    pause
    exit /b 1
)

set GOOS=
set GOARCH=

echo.
echo Build complete:
echo   bin\model-price-collector-windows-amd64.exe
echo   bin\model-price-collector-linux-amd64
pause
exit /b 0
