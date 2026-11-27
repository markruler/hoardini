$ErrorActionPreference = 'Stop'

$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$distPath = [System.IO.Path]::GetFullPath((Join-Path $projectRoot 'dist'))
$expectedPrefix = $projectRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
if (-not $distPath.StartsWith($expectedPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'Build output must be inside the project directory.'
}

Push-Location $projectRoot
try {
    & npm test
    if ($LASTEXITCODE -ne 0) { throw 'Tests failed.' }

    foreach ($script in @('background.js', 'content.js', 'mse-hook.js', 'mse-capture.js', 'image-scan.js', 'zip-writer.js', 'reel-controller.js', 'gallery.src.js', 'media-utils.js', 'popup.js', 'stream-parser.js', 'converter.src.js', 'ffmpeg-client.js', 'ffmpeg-worker.src.js')) {
        & node --check $script
        if ($LASTEXITCODE -ne 0) { throw "Syntax check failed: $script" }
    }

    & node 'scripts/version-check.mjs'
    if ($LASTEXITCODE -ne 0) { throw 'Version check failed.' }

    $manifest = Get-Content -LiteralPath 'manifest.json' -Raw | ConvertFrom-Json
    $version = $manifest.version

    if (Test-Path -LiteralPath $distPath) {
        Remove-Item -LiteralPath $distPath -Recurse -Force
    }
    $unpackedPath = Join-Path $distPath 'unpacked'
    $iconPath = Join-Path $unpackedPath 'icons'
    New-Item -ItemType Directory -Path $iconPath -Force | Out-Null

    foreach ($file in @('LICENSE', 'THIRD_PARTY_NOTICES.md', 'manifest.json', 'background.js', 'content.js', 'mse-hook.js', 'mse-capture.js', 'image-scan.js', 'zip-writer.js', 'reel-controller.js', 'media-utils.js', 'popup.html', 'popup.css', 'popup.js', 'stream-parser.js', 'converter.html', 'converter.css')) {
        Copy-Item -LiteralPath (Join-Path $projectRoot $file) -Destination $unpackedPath
    }
    Copy-Item -Path (Join-Path $projectRoot 'icons\*.png') -Destination $iconPath
    $licensePath = Join-Path $unpackedPath 'licenses'
    New-Item -ItemType Directory -Path $licensePath -Force | Out-Null
    Copy-Item -Path (Join-Path $projectRoot 'licenses\*.txt') -Destination $licensePath

    $esbuild = Join-Path $projectRoot 'node_modules\.bin\esbuild.cmd'
    if (-not (Test-Path -LiteralPath $esbuild)) { throw 'Run npm install before building.' }
    & $esbuild 'converter.src.js' '--bundle' '--format=esm' '--platform=browser' '--target=chrome109' "--outfile=$projectRoot\converter.js"
    if ($LASTEXITCODE -ne 0) { throw 'Converter bundle failed.' }
    & $esbuild 'ffmpeg-worker.src.js' '--bundle' '--format=esm' '--platform=browser' '--target=chrome109' "--outfile=$projectRoot\ffmpeg-worker.js"
    if ($LASTEXITCODE -ne 0) { throw 'FFmpeg worker bundle failed.' }
    Copy-Item -LiteralPath (Join-Path $projectRoot 'node_modules\@ffmpeg\core\dist\esm\ffmpeg-core.js') -Destination $projectRoot
    Copy-Item -LiteralPath (Join-Path $projectRoot 'node_modules\@ffmpeg\core\dist\esm\ffmpeg-core.wasm') -Destination $projectRoot
    foreach ($file in @('converter.js', 'ffmpeg-worker.js', 'ffmpeg-core.js', 'ffmpeg-core.wasm')) {
        Copy-Item -LiteralPath (Join-Path $projectRoot $file) -Destination $unpackedPath
    }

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
        foreach ($required in @('LICENSE', 'THIRD_PARTY_NOTICES.md', 'licenses/GPL-2.0.txt', 'manifest.json', 'background.js', 'content.js', 'mse-hook.js', 'mse-capture.js', 'image-scan.js', 'zip-writer.js', 'reel-controller.js', 'popup.html', 'popup.css', 'popup.js', 'media-utils.js', 'converter.html', 'converter.css', 'converter.js', 'stream-parser.js', 'ffmpeg-worker.js', 'ffmpeg-core.js', 'ffmpeg-core.wasm')) {
            if ($entries -notcontains $required) { throw "Missing ZIP entry: $required" }
        }
    }
    finally { $archive.Dispose() }

    Write-Host "Built: $zipPath"
    Write-Host "Unpacked: $unpackedPath"
}
finally { Pop-Location }
