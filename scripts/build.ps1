$ErrorActionPreference = 'Stop'

$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$distPath = [System.IO.Path]::GetFullPath((Join-Path $projectRoot 'dist'))
$expectedPrefix = $projectRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
if (-not $distPath.StartsWith($expectedPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'Build output must be inside the project directory.'
}

# Files copied into dist/unpacked at the same relative paths, so the project root and dist/unpacked load identically.
$packagedFiles = @(
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'manifest.json',
    'licenses/GPL-2.0.txt',
    'src/popup/popup.html',
    'src/popup/popup.css',
    'src/panel/panel.html',
    'src/panel/panel.css',
    'generated/background.js',
    'generated/content.js',
    'generated/mse-hook.js',
    'generated/image-scan.js',
    'generated/reel.js',
    'generated/popup.js',
    'generated/panel.js',
    'generated/ffmpeg-worker.js',
    'generated/ffmpeg-core.js',
    'generated/ffmpeg-core.wasm'
)

Push-Location $projectRoot
try {
    if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'node_modules'))) { throw 'Run npm install before building.' }

    # npm test bundles src/ into generated/ before running the unit tests.
    & npm test
    if ($LASTEXITCODE -ne 0) { throw 'Tests failed.' }

    & npm run lint
    if ($LASTEXITCODE -ne 0) { throw 'Lint failed.' }

    & node 'scripts/version-check.mjs'
    if ($LASTEXITCODE -ne 0) { throw 'Version check failed.' }

    $manifest = Get-Content -LiteralPath 'manifest.json' -Raw | ConvertFrom-Json
    $version = $manifest.version

    if (Test-Path -LiteralPath $distPath) {
        Remove-Item -LiteralPath $distPath -Recurse -Force
    }
    $unpackedPath = Join-Path $distPath 'unpacked'
    New-Item -ItemType Directory -Path $unpackedPath -Force | Out-Null

    foreach ($file in $packagedFiles) {
        $source = Join-Path $projectRoot $file
        if (-not (Test-Path -LiteralPath $source)) { throw "Missing build input: $file" }
        $target = Join-Path $unpackedPath $file
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
        Copy-Item -LiteralPath $source -Destination $target
    }
    $iconPath = Join-Path $unpackedPath 'icons'
    New-Item -ItemType Directory -Path $iconPath -Force | Out-Null
    Copy-Item -Path (Join-Path $projectRoot 'icons\*.png') -Destination $iconPath

    $zipPath = Join-Path $distPath "Hoardini-v$version.zip"
    # Windows PowerShell 5.1 writes backslash entry separators with both Compress-Archive and ZipFile, which breaks
    # subfolders such as licenses/ and icons/ when the ZIP is extracted on macOS or Linux. Name entries explicitly.
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $unpackedRoot = (Resolve-Path -LiteralPath $unpackedPath).Path.TrimEnd([System.IO.Path]::DirectorySeparatorChar)
    $writer = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($item in Get-ChildItem -LiteralPath $unpackedRoot -Recurse -File) {
            $entryName = $item.FullName.Substring($unpackedRoot.Length + 1).Replace([System.IO.Path]::DirectorySeparatorChar, '/')
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($writer, $item.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    }
    finally { $writer.Dispose() }
    $archive = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
        $entries = @($archive.Entries | ForEach-Object FullName)
        foreach ($required in $packagedFiles + @('icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png')) {
            if ($entries -notcontains $required) { throw "Missing ZIP entry: $required" }
        }
    }
    finally { $archive.Dispose() }

    Write-Host "Built: $zipPath"
    Write-Host "Unpacked: $unpackedPath"
}
finally { Pop-Location }
