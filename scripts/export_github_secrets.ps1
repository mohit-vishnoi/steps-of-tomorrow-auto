[CmdletBinding()]
param(
    [switch]$ShowValues,
    [switch]$PushWithGh,
    [switch]$CopyEach,
    [switch]$SyncPortal,
    [string]$WebAppUrl = "https://script.google.com/macros/s/AKfycbwzEZjWLDEgq_Yu5knX8-CsQPbpY7PCkaR1fCKvsQHkv7Qjgnc-FGgqee80wVeuwys1/exec",
    [string]$OwnerEmail = "pwdmohitvishnoi@gmail.com",
    [string]$Otp = "",
    [switch]$RequestOtpOnly,
    [string]$Repo
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.Net.Http

$cfgDir = Join-Path $env:USERPROFILE ".config\youtube-data-api"
$secretPath = Join-Path $cfgDir "client_secret.json"
$tokenPath = Join-Path $cfgDir "token.json"

function Unprotect-Dpapi([string]$CipherText) {
    if ([string]::IsNullOrWhiteSpace($CipherText)) { return "" }
    $enc = [Convert]::FromBase64String($CipherText)
    $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
        $enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    return [System.Text.Encoding]::UTF8.GetString($bytes)
}

if (-not (Test-Path $secretPath)) {
    throw "Missing $secretPath. Run yt_api.ps1 -Action setup first."
}
if (-not (Test-Path $tokenPath)) {
    throw "Missing $tokenPath. Run yt_api.ps1 -Action auth first."
}

$rawSecret = Get-Content -Raw -Encoding UTF8 $secretPath | ConvertFrom-Json
$node = if ($rawSecret.installed) { $rawSecret.installed } elseif ($rawSecret.web) { $rawSecret.web } else { $rawSecret }
$clientId = [string]$node.client_id
$clientSecret = if ($node.client_secret_dpapi) { Unprotect-Dpapi $node.client_secret_dpapi } else { [string]$node.client_secret }

$rawToken = Get-Content -Raw -Encoding UTF8 $tokenPath | ConvertFrom-Json
$refreshToken = Unprotect-Dpapi ([string]$rawToken.refresh_token_dpapi)

$geminiKey = $env:GEMINI_API_KEY
if (-not $geminiKey) { $geminiKey = [Environment]::GetEnvironmentVariable("GEMINI_API_KEY", "User") }
if (-not $geminiKey) { $geminiKey = [Environment]::GetEnvironmentVariable("GEMINI_API_KEY", "Machine") }

if (-not $clientId -or -not $clientSecret -or -not $refreshToken) {
    throw "Could not extract YT_CLIENT_ID, YT_CLIENT_SECRET, or YT_REFRESH_TOKEN."
}

# Verify refresh token live against Google OAuth endpoint
$form = [System.Collections.Generic.Dictionary[string, string]]::new()
$form.Add("client_id", $clientId)
$form.Add("client_secret", $clientSecret)
$form.Add("refresh_token", $refreshToken)
$form.Add("grant_type", "refresh_token")

$client = [System.Net.Http.HttpClient]::new()
try {
    $content = [System.Net.Http.FormUrlEncodedContent]::new($form)
    $resp = $client.PostAsync("https://oauth2.googleapis.com/token", $content).GetAwaiter().GetResult()
    $body = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    if (-not $resp.IsSuccessStatusCode) {
        throw "Refresh token validation failed ($($resp.StatusCode)): $body"
    }
    Write-Host "TOKEN_CHECK_OK: YouTube OAuth refresh token verified live." -ForegroundColor Green
} finally {
    $client.Dispose()
}

if ($PushWithGh) {
    $gh = Get-Command gh -ErrorAction SilentlyContinue
    if (-not $gh) {
        throw "GitHub CLI (gh) is not installed. Run: winget install --id GitHub.cli"
    }
    $repoArgs = if ($Repo) { @("--repo", $Repo) } else { @() }
    if ($geminiKey) {
        & gh secret set GEMINI_API_KEY --body $geminiKey @repoArgs
    }
    & gh secret set YT_CLIENT_ID --body $clientId @repoArgs
    & gh secret set YT_CLIENT_SECRET --body $clientSecret @repoArgs
    & gh secret set YT_REFRESH_TOKEN --body $refreshToken @repoArgs
    Write-Host "GH_SECRETS_OK: YouTube OAuth secrets updated in GitHub Actions." -ForegroundColor Green
    exit 0
}

Write-Host ""
Write-Host "=== GITHUB SECRETS READY CHECK ===" -ForegroundColor Cyan
Write-Host ("GEMINI_API_KEY   : {0} (len={1})" -f $(if ($geminiKey) { "FOUND" } else { "MISSING" }), $geminiKey.Length)
Write-Host ("YT_CLIENT_ID     : FOUND (len={0})" -f $clientId.Length)
Write-Host ("YT_CLIENT_SECRET : FOUND (len={0})" -f $clientSecret.Length)
Write-Host ("YT_REFRESH_TOKEN : FOUND (len={0})" -f $refreshToken.Length)

if ($SyncPortal -or $RequestOtpOnly) {
    Write-Host ""
    Write-Host "=== SYNCING CREDENTIALS TO CLOUD WEB APP PORTAL ===" -ForegroundColor Cyan
    $reqClient = [System.Net.Http.HttpClient]::new()
    try {
        if (-not $Otp) {
            $reqBody = @{ action = "setup_request_otp"; email = $OwnerEmail } | ConvertTo-Json -Compress
            $reqContent = [System.Net.Http.StringContent]::new($reqBody, [System.Text.Encoding]::UTF8, "text/plain")
            $otpSend = $reqClient.PostAsync($WebAppUrl, $reqContent).GetAwaiter().GetResult()
            $otpJson = $otpSend.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
            if (-not $otpJson.ok) {
                throw ("OTP request failed: " + $otpJson.error)
            }
            Write-Host ("OTP_SENT: A 6-digit verification code was emailed to " + $OwnerEmail) -ForegroundColor Green
            if ($RequestOtpOnly) { exit 0 }
            $Otp = (Read-Host "Enter 6-digit OTP from your Gmail").Trim()
        }

        $secretsPayload = @{
            GEMINI_API_KEY   = $geminiKey
            YT_CLIENT_ID     = $clientId
            YT_CLIENT_SECRET = $clientSecret
            YT_REFRESH_TOKEN = $refreshToken
        }
        $syncBody = @{
            action  = "setup_sync_config"
            email   = $OwnerEmail
            otp     = $Otp.Trim()
            secrets = $secretsPayload
        } | ConvertTo-Json -Depth 5 -Compress

        $syncContent = [System.Net.Http.StringContent]::new($syncBody, [System.Text.Encoding]::UTF8, "text/plain")
        $syncResp = $reqClient.PostAsync($WebAppUrl, $syncContent).GetAwaiter().GetResult()
        $syncJson = $syncResp.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
        if (-not $syncJson.ok) {
            throw ("Portal sync failed: " + $syncJson.error)
        }
        Write-Host ("SYNC_PORTAL_OK: Updated properties = " + (($syncJson.updated_keys) -join ", ")) -ForegroundColor Green
        Write-Host ("TELEGRAM_WEBHOOK_OK=" + $syncJson.webhook.ok) -ForegroundColor Green
    } finally {
        $reqClient.Dispose()
    }
    exit 0
}

if ($CopyEach) {
    $pairs = @(
        @{ Name = "GEMINI_API_KEY"; Value = $geminiKey },
        @{ Name = "YT_CLIENT_ID"; Value = $clientId },
        @{ Name = "YT_CLIENT_SECRET"; Value = $clientSecret },
        @{ Name = "YT_REFRESH_TOKEN"; Value = $refreshToken }
    )
    Write-Host ""
    Write-Host "=== CLIPBOARD STEPPER FOR APPS SCRIPT ===" -ForegroundColor Cyan
    foreach ($item in $pairs) {
        if (-not $item.Value) { continue }
        Set-Clipboard -Value $item.Value
        Write-Host ("COPIED {0} (len={1}) to clipboard. Paste into Apps Script, then press Enter..." -f $item.Name, $item.Value.Length) -ForegroundColor Yellow
        [void](Read-Host)
    }
    Write-Host "CLIPBOARD_STEPPER_DONE: All 4 values copied one by one cleanly." -ForegroundColor Green
} elseif ($ShowValues) {
    Write-Host ""
    Write-Host "Copy these into GitHub Repo / Apps Script Project Settings -> Script properties:" -ForegroundColor Yellow
    Write-Host "GEMINI_API_KEY=$geminiKey"
    Write-Host "YT_CLIENT_ID=$clientId"
    Write-Host "YT_CLIENT_SECRET=$clientSecret"
    Write-Host "YT_REFRESH_TOKEN=$refreshToken"
} else {
    Write-Host ""
    Write-Host "Tip: Run with -PushWithGh, -CopyEach (screen-reader friendly clipboard stepper), OR -ShowValues in your private PowerShell."
}
