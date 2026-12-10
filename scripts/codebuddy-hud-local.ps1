# Launch the installed CodeBuddy with a local HUD bridge for the verified TUI bundle.
$hudNpmRoot = $PSScriptRoot
$hudOriginal = Join-Path $hudNpmRoot 'codebuddy.ps1'
if (-not (Test-Path -LiteralPath $hudOriginal -PathType Leaf)) {
    $hudStockScript = Get-Command codebuddy.ps1 -CommandType ExternalScript -ErrorAction SilentlyContinue
    if ($hudStockScript) {
        $hudOriginal = $hudStockScript.Source
        $hudNpmRoot = Split-Path -Parent $hudOriginal
    } else {
        $hudOriginal = (Get-Command codebuddy -ErrorAction Stop).Name
    }
}
$hudLaunch = $hudOriginal
$hudArgs = @($args)
$hudPackage = Join-Path $hudNpmRoot 'node_modules/@tencent-ai/codebuddy-code'
$hudEntry = Join-Path $hudPackage 'bin/codebuddy'
$hudBundle = Join-Path $hudPackage 'dist/codebuddy.js'
$hudPreload = Join-Path $PSScriptRoot 'codebuddy-hud-local.preload.cjs'

try {
    $hudManifest = Get-Content -Raw -LiteralPath (Join-Path $hudPackage 'package.json') -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    if ($hudManifest.name -ceq '@tencent-ai/codebuddy-code' -and
        $hudManifest.version -ceq '2.190.0' -and
        (Get-FileHash -LiteralPath $hudEntry -Algorithm SHA256 -ErrorAction Stop).Hash -ieq 'ea76849c89330ebeecd598d049e1792ae4f7498ffec1a822814c349cf290caff' -and
        (Test-Path -LiteralPath $hudPreload -PathType Leaf) -and
        (Get-FileHash -LiteralPath $hudBundle -Algorithm SHA256 -ErrorAction Stop).Hash -ieq 'f388d9bc8c1b091bf930bb3857eb549f67759668394fe57a9f1aa02ed51cfe91') {
        $hudNode = Join-Path $hudNpmRoot 'node.exe'
        if (-not (Test-Path -LiteralPath $hudNode -PathType Leaf)) {
            $hudNode = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
        }
        $hudArgs = @('--require', $hudPreload, $hudEntry) + $hudArgs
        $hudLaunch = $hudNode
    }
} catch {
    # Use the npm launcher if the local bridge cannot be verified.
}

if ($MyInvocation.ExpectingInput) {
    $input | & $hudLaunch @hudArgs
} else {
    & $hudLaunch @hudArgs
}
exit $LASTEXITCODE
