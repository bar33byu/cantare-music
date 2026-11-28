$ErrorActionPreference = 'Continue'
$projectRoot = Split-Path -Parent $PSScriptRoot
$backupRoot = Join-Path $projectRoot 'backups'
$logPath = Join-Path $backupRoot 'scheduled-backup.log'
$nodePath = (Get-Command node -ErrorAction Stop).Source

New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
Add-Content -Path $logPath -Value "[$(Get-Date -Format o)] Starting scheduled Cantare backup."
Push-Location $projectRoot
try {
    & $nodePath --env-file-if-exists=.env.local scripts/backup-cantare.mjs *>> $logPath
    $backupExitCode = $LASTEXITCODE
} catch {
    Add-Content -Path $logPath -Value "[$(Get-Date -Format o)] Backup runner error: $($_.Exception.Message)"
    $backupExitCode = 1
} finally {
    Pop-Location
}
Add-Content -Path $logPath -Value "[$(Get-Date -Format o)] Backup exit code: $backupExitCode"
exit $backupExitCode
