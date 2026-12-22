# Compatibility entry point. Nothing runs on plugin install.
$ErrorActionPreference='Stop'
& (Get-Command node.exe -CommandType Application).Source (Join-Path $PSScriptRoot 'build.mjs')
exit $LASTEXITCODE
