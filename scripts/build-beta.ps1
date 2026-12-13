$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)
$config = Get-Content -Raw wrangler.json | ConvertFrom-Json
$stage = $config.env.staging
if ($stage.name -ne "sondage-beta" -or $stage.vars.BETA_MODE -ne "preproduction" -or
    $stage.d1_databases[0].database_name -ne "alumni_beta") {
  throw "Configuration beta inattendue."
}
$databases = node_modules\.bin\wrangler.cmd d1 list --json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw "Acces D1 indisponible." }
$beta = @($databases | Where-Object { $_.name -eq "alumni_beta" })
if ($beta.Count -ne 1 -or !$beta[0].uuid) { throw "Base alumni_beta introuvable." }
$stage.d1_databases[0] | Add-Member -NotePropertyName database_id -NotePropertyValue $beta[0].uuid
$config | ConvertTo-Json -Depth 20 | Set-Content .wrangler-staging.local.json -Encoding utf8
if (!$env:NEXT_PUBLIC_TURNSTILE_SITE_KEY -or !$env:NEXT_PUBLIC_TURNSTILE_SITE_KEY.StartsWith("0x")) {
  throw "Cle publique Turnstile de preproduction manquante."
}
$env:NEXT_PUBLIC_ISOLATED_BETA = "false"
$env:NEXT_PUBLIC_PREPRODUCTION = "true"
$env:WRANGLER_LOAD_DOT_ENV = "false"
$env:CLOUDFLARE_ENV = "staging"
$env:NEXT_PRIVATE_STANDALONE = "true"
# On Windows the OpenNext Turbopack plugin misses chunks with backslash paths.
node_modules\.bin\next.cmd build --webpack
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run build:cloudflare -- --skipNextBuild --env staging --config .wrangler-staging.local.json
exit $LASTEXITCODE
