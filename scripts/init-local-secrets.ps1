[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$target = Join-Path (Split-Path -Parent $PSScriptRoot) '.dev.vars'
if (Test-Path -LiteralPath $target) {
    Write-Output 'Local secrets file already exists. Kept existing values.'
    return
}

$keys = @('JWT_SECRET', 'PASSWORD_PEPPER', 'ADMIN_PASSWORD_SECRET')
$buffer = [System.Text.StringBuilder]::new()
foreach ($name in $keys) {
    $bytes = [byte[]]::new(32)
    [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
    [void]$buffer.AppendLine($name + '=' + [Convert]::ToHexString($bytes).ToLowerInvariant())
}

$file = [System.IO.File]::Open($target, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
try {
    $encoding = [System.Text.UTF8Encoding]::new($false)
    $content = $encoding.GetBytes($buffer.ToString())
    $file.Write($content, 0, $content.Length)
} finally {
    $file.Dispose()
}
Write-Output 'Created local secrets file. Values withheld.'
