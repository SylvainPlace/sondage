param(
  [string]$FirebaseJson,
  [string]$From = "onboarding@resend.dev"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $root ".env.local"
if (-not $FirebaseJson) {
  $downloads = Join-Path $HOME "Downloads"
  $files = @(Get-ChildItem -LiteralPath $downloads -Filter "nil-alumni-firebase-adminsdk-*.json" -File -ErrorAction SilentlyContinue)
  if ($files.Count -eq 1) {
    $FirebaseJson = $files[0].FullName
    Write-Host "Fichier Firebase Admin trouve dans Downloads."
  } else {
    $FirebaseJson = Read-Host "Chemin du JSON Firebase Admin (nil-alumni)"
  }
}
$file = (Resolve-Path -LiteralPath $FirebaseJson.Trim().Trim('"').Trim("'")).Path
if ($file.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Conservez le JSON hors du depot."
}
$account = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
if ($account.type -ne "service_account" -or $account.project_id -ne "nil-alumni" -or
    $account.client_email -notmatch '^[a-z0-9-]+@nil-alumni\.iam\.gserviceaccount\.com$' -or
    $account.private_key -notmatch '\A-----BEGIN PRIVATE KEY-----[a-zA-Z0-9+/=\r\n]+-----END PRIVATE KEY-----\s*\z') {
  throw "Le fichier doit correspondre au compte de service du projet nil-alumni."
}
if ($From -notmatch '^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$') { throw "Expediteur invalide." }
$secure = Read-Host "Cle API Resend (saisie masquee)" -AsSecureString
try {
  $key = [Net.NetworkCredential]::new("", $secure).Password.Trim()
  if ($key -notmatch '^re_[a-zA-Z0-9_-]{10,}$') { throw "Format de cle Resend invalide." }
  $values = [ordered]@{
    FIREBASE_PROJECT_ID = $account.project_id
    FIREBASE_CLIENT_EMAIL = $account.client_email
    FIREBASE_PRIVATE_KEY = $account.private_key.Replace("`r","").Replace("`n",'\n')
    RESEND_FROM_EMAIL = $From
    RESEND_API_KEY = $key
  }
  $content = [IO.File]::ReadAllText($target)
  foreach ($name in $values.Keys) {
    $line = $name + '="' + $values[$name] + '"'
    $pattern = "(?m)^" + $name + '=[^\r\n]*'
    if ($content -match $pattern) {
      $content = $content -replace $pattern, $line
    } else {
      $content = $content.TrimEnd("`r","`n") + "`r`n" + $line + "`r`n"
    }
  }
  [IO.File]::WriteAllText($target, $content, [Text.UTF8Encoding]::new($false))
  Write-Host "Firebase Admin et Resend enregistres dans .env.local."
} finally {
  $secure.Dispose()
}
