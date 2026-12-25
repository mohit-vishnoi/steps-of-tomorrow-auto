[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("help", "status", "setup", "auth", "channel", "videos", "analytics", "verify", "upload", "update", "delete", "caption", "thumbnail")]
    [string]$Action,

    [string]$ClientSecretPath,
    [string]$ClientId,
    [string]$ClientSecret,
    [switch]$IncludeAnalytics = $true,
    [switch]$NoBrowser,

    [int]$MaxResults = 10,

    [string]$VideoId,
    [string]$VideoPath,
    [string]$Title,
    [string]$Description = "",
    [string]$DescriptionPath,
    [string[]]$Tags = @(),
    [string]$CategoryId = "28",
    [string]$Language = "hi",
    [ValidateSet("private", "unlisted", "public")]
    [string]$PrivacyStatus = "private",
    [string]$PublishAt,
    [switch]$MadeForKids,
    [switch]$ContainsSyntheticMedia,

    [string]$CaptionPath,
    [string]$CaptionName = "Hindi",
    [string]$ThumbnailPath
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

Add-Type -AssemblyName System.Net.Http
Add-Type -AssemblyName System.Security

$ConfigDir = Join-Path $env:USERPROFILE ".config\youtube-data-api"
$SecretStorePath = Join-Path $ConfigDir "client_secret.json"
$TokenStorePath = Join-Path $ConfigDir "token.json"

function Ensure-ConfigDir {
    if (-not (Test-Path $ConfigDir)) {
        New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null
    }
}

function Protect-Text([string]$PlainText) {
    if ([string]::IsNullOrEmpty($PlainText)) { return "" }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($PlainText)
    $enc = [System.Security.Cryptography.ProtectedData]::Protect(
        $bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    return [Convert]::ToBase64String($enc)
}

function Unprotect-Text([string]$CipherText) {
    if ([string]::IsNullOrEmpty($CipherText)) { return "" }
    $enc = [Convert]::FromBase64String($CipherText)
    $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
        $enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    return [System.Text.Encoding]::UTF8.GetString($bytes)
}

function ConvertTo-Base64Url([byte[]]$Bytes) {
    return [Convert]::ToBase64String($Bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

function New-RandomBase64Url([int]$ByteCount = 32) {
    $buf = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buf) } finally { $rng.Dispose() }
    return ConvertTo-Base64Url $buf
}

function Get-ClientConfig {
    if (-not (Test-Path $SecretStorePath)) {
        throw "OAuth client configuration not found at '$SecretStorePath'. Run -Action setup first."
    }
    $raw = Get-Content -Raw -Encoding UTF8 $SecretStorePath | ConvertFrom-Json
    $node = if ($raw.installed) { $raw.installed } elseif ($raw.web) { $raw.web } else { $raw }
    $cid = [string]$node.client_id
    $csec = if ($node.client_secret_dpapi) {
        Unprotect-Text $node.client_secret_dpapi
    } else {
        [string]$node.client_secret
    }
    if ([string]::IsNullOrWhiteSpace($cid)) {
        throw "Invalid client_secret.json: missing client_id."
    }
    return [PSCustomObject]@{
        ClientId     = $cid
        ClientSecret = $csec
        AuthUri      = if ($node.auth_uri) { [string]$node.auth_uri } else { "https://accounts.google.com/o/oauth2/v2/auth" }
        TokenUri     = if ($node.token_uri) { [string]$node.token_uri } else { "https://oauth2.googleapis.com/token" }
    }
}

function Save-TokenPayload($TokenObj) {
    Ensure-ConfigDir
    $expiresAt = (Get-Date).ToUniversalTime().AddSeconds([int]$TokenObj.expires_in - 60)
    $stored = [ordered]@{
        access_token_dpapi  = Protect-Text ([string]$TokenObj.access_token)
        refresh_token_dpapi = if ($TokenObj.refresh_token) { Protect-Text ([string]$TokenObj.refresh_token) } else { $null }
        scope               = [string]$TokenObj.scope
        token_type          = [string]$TokenObj.token_type
        expires_at_utc      = $expiresAt.ToString("o")
    }
    if (-not $stored.refresh_token_dpapi -and (Test-Path $TokenStorePath)) {
        $prev = Get-Content -Raw -Encoding UTF8 $TokenStorePath | ConvertFrom-Json
        $stored.refresh_token_dpapi = $prev.refresh_token_dpapi
    }
    $json = $stored | ConvertTo-Json -Depth 4
    [System.IO.File]::WriteAllText($TokenStorePath, $json, [System.Text.UTF8Encoding]::new($false))
}

function Invoke-OAuthTokenExchange([string]$TokenUri, [hashtable]$FormParams) {
    $pairs = @()
    foreach ($k in $FormParams.Keys) {
        if ($null -ne $FormParams[$k] -and $FormParams[$k] -ne "") {
            $pairs += ("{0}={1}" -f [Uri]::EscapeDataString($k), [Uri]::EscapeDataString([string]$FormParams[$k]))
        }
    }
    $bodyStr = $pairs -join "&"
    $client = [System.Net.Http.HttpClient]::new()
    try {
        $content = [System.Net.Http.StringContent]::new($bodyStr, [System.Text.Encoding]::UTF8, "application/x-www-form-urlencoded")
        $resp = $client.PostAsync($TokenUri, $content).GetAwaiter().GetResult()
        $respText = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        if (-not $resp.IsSuccessStatusCode) {
            throw "OAuth token request failed ($($resp.StatusCode)): $respText"
        }
        return ($respText | ConvertFrom-Json)
    } finally {
        $client.Dispose()
    }
}

function Get-AccessToken {
    if (-not (Test-Path $TokenStorePath)) {
        throw "OAuth token not found at '$TokenStorePath'. Run -Action auth first."
    }
    $stored = Get-Content -Raw -Encoding UTF8 $TokenStorePath | ConvertFrom-Json
    $expUtc = [DateTime]::Parse($stored.expires_at_utc).ToUniversalTime()
    if ((Get-Date).ToUniversalTime() -lt $expUtc -and $stored.access_token_dpapi) {
        return Unprotect-Text $stored.access_token_dpapi
    }
    if (-not $stored.refresh_token_dpapi) {
        throw "Access token expired and no refresh token is stored. Run -Action auth again."
    }
    $cfg = Get-ClientConfig
    $refresh = Unprotect-Text $stored.refresh_token_dpapi
    $tok = Invoke-OAuthTokenExchange -TokenUri $cfg.TokenUri -FormParams @{
        client_id     = $cfg.ClientId
        client_secret = $cfg.ClientSecret
        refresh_token = $refresh
        grant_type    = "refresh_token"
    }
    Save-TokenPayload $tok
    return [string]$tok.access_token
}

function Invoke-YtJsonGet([string]$Url, [string]$AccessToken) {
    $client = [System.Net.Http.HttpClient]::new()
    try {
        $req = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, $Url)
        $req.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new("Bearer", $AccessToken)
        $resp = $client.SendAsync($req).GetAwaiter().GetResult()
        $text = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        if (-not $resp.IsSuccessStatusCode) {
            throw "YouTube API GET failed ($($resp.StatusCode)) for ${Url}: $text"
        }
        return ($text | ConvertFrom-Json)
    } finally {
        $client.Dispose()
    }
}

function Get-FreeTcpPort {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    try {
        $listener.Start()
        return ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    } finally {
        $listener.Stop()
    }
}

function Parse-QueryString([string]$Query) {
    $dict = @{}
    if ([string]::IsNullOrWhiteSpace($Query)) { return $dict }
    $q = $Query.TrimStart("?")
    foreach ($part in ($q -split "&")) {
        if ($part -match "^([^=]+)=(.*)$") {
            $k = [Uri]::UnescapeDataString($Matches[1])
            $v = [Uri]::UnescapeDataString($Matches[2].Replace("+", " "))
            $dict[$k] = $v
        }
    }
    return $dict
}

function Invoke-Setup {
    Ensure-ConfigDir
    if ($ClientSecretPath) {
        if (-not (Test-Path -LiteralPath $ClientSecretPath)) {
            throw "ClientSecretPath not found: $ClientSecretPath"
        }
        $raw = Get-Content -Raw -Encoding UTF8 -LiteralPath $ClientSecretPath | ConvertFrom-Json
        $node = if ($raw.installed) { $raw.installed } elseif ($raw.web) { $raw.web } else { $raw }
        if (-not $node.client_id) {
            throw "JSON file does not contain client_id."
        }
        $payload = [ordered]@{
            installed = [ordered]@{
                client_id           = [string]$node.client_id
                client_secret_dpapi = Protect-Text ([string]$node.client_secret)
                auth_uri            = if ($node.auth_uri) { [string]$node.auth_uri } else { "https://accounts.google.com/o/oauth2/v2/auth" }
                token_uri           = if ($node.token_uri) { [string]$node.token_uri } else { "https://oauth2.googleapis.com/token" }
                project_id          = [string]$node.project_id
            }
        }
        $json = $payload | ConvertTo-Json -Depth 4
        [System.IO.File]::WriteAllText($SecretStorePath, $json, [System.Text.UTF8Encoding]::new($false))
        Write-Output "SETUP_OK: Saved OAuth client config (DPAPI-protected secret) to $SecretStorePath"
        return
    }
    if ($ClientId) {
        $payload = [ordered]@{
            installed = [ordered]@{
                client_id           = $ClientId.Trim()
                client_secret_dpapi = Protect-Text $ClientSecret.Trim()
                auth_uri            = "https://accounts.google.com/o/oauth2/v2/auth"
                token_uri           = "https://oauth2.googleapis.com/token"
            }
        }
        $json = $payload | ConvertTo-Json -Depth 4
        [System.IO.File]::WriteAllText($SecretStorePath, $json, [System.Text.UTF8Encoding]::new($false))
        Write-Output "SETUP_OK: Saved OAuth ClientId config to $SecretStorePath"
        return
    }
    throw "Provide -ClientSecretPath <path\to\client_secret.json> or -ClientId <id> [-ClientSecret <secret>]."
}

function Invoke-Auth {
    $cfg = Get-ClientConfig
    $port = Get-FreeTcpPort
    $redirectUri = "http://127.0.0.1:$port/"
    $state = New-RandomBase64Url 24
    $codeVerifier = New-RandomBase64Url 48

    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $challengeBytes = $sha.ComputeHash([System.Text.Encoding]::ASCII.GetBytes($codeVerifier))
    } finally {
        $sha.Dispose()
    }
    $codeChallenge = ConvertTo-Base64Url $challengeBytes

    $scopes = @(
        "https://www.googleapis.com/auth/youtube.upload",
        "https://www.googleapis.com/auth/youtube.force-ssl",
        "https://www.googleapis.com/auth/youtube.readonly",
        "https://www.googleapis.com/auth/yt-analytics.readonly"
    )

    $authUrl = "{0}?client_id={1}&redirect_uri={2}&response_type=code&scope={3}&code_challenge={4}&code_challenge_method=S256&access_type=offline&prompt=consent&state={5}" -f `
        $cfg.AuthUri,
        [Uri]::EscapeDataString($cfg.ClientId),
        [Uri]::EscapeDataString($redirectUri),
        [Uri]::EscapeDataString(($scopes -join " ")),
        [Uri]::EscapeDataString($codeChallenge),
        [Uri]::EscapeDataString($state)

    $http = [System.Net.HttpListener]::new()
    $http.Prefixes.Add($redirectUri)
    $http.Start()

    [Console]::Out.WriteLine("OAUTH_URL=$authUrl")
    [Console]::Out.WriteLine("LISTENING_ON=$redirectUri")
    [Console]::Out.Flush()
    if (-not $NoBrowser) {
        Start-Process $authUrl
    }

    try {
        $ctxTask = $http.GetContextAsync()
        if (-not $ctxTask.Wait([TimeSpan]::FromMinutes(10))) {
            throw "Timed out after 10 minutes waiting for Google OAuth consent callback."
        }
        $ctx = $ctxTask.Result
        $qs = Parse-QueryString $ctx.Request.Url.Query

        $html = "<html><body style='font-family:sans-serif;padding:24px;'><h2>YouTube API Authorization Received</h2><p>You may close this tab and return to Antigravity.</p></body></html>"
        if ($qs["error"]) {
            $html = "<html><body style='font-family:sans-serif;padding:24px;'><h2>Authorization Failed</h2><p>$($qs['error'])</p></body></html>"
        }
        $buf = [System.Text.Encoding]::UTF8.GetBytes($html)
        $ctx.Response.ContentType = "text/html; charset=utf-8"
        $ctx.Response.ContentLength64 = $buf.Length
        $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
        $ctx.Response.OutputStream.Close()

        if ($qs["error"]) { throw "OAuth consent denied/failed: $($qs['error'])" }
        if ($qs["state"] -ne $state) { throw "OAuth state mismatch; aborting." }
        $code = $qs["code"]
        if (-not $code) { throw "Missing authorization code in loopback callback." }

        $tok = Invoke-OAuthTokenExchange -TokenUri $cfg.TokenUri -FormParams @{
            client_id     = $cfg.ClientId
            client_secret = $cfg.ClientSecret
            code          = $code
            code_verifier = $codeVerifier
            redirect_uri  = $redirectUri
            grant_type    = "authorization_code"
        }
        Save-TokenPayload $tok
        Write-Output "AUTH_OK: OAuth refresh token saved (DPAPI-protected) at $TokenStorePath"
    } finally {
        $http.Stop()
        $http.Close()
    }
}

function Invoke-ResumableVideoUpload {
    if (-not $VideoPath -or -not (Test-Path -LiteralPath $VideoPath)) {
        throw "VideoPath not found: $VideoPath"
    }
    if (-not $Title) {
        throw "Title is required for -Action upload."
    }
    if ($DescriptionPath) {
        if (-not (Test-Path -LiteralPath $DescriptionPath)) { throw "DescriptionPath not found: $DescriptionPath" }
        $resolvedDesc = (Resolve-Path -LiteralPath $DescriptionPath).ProviderPath
        $Description = [System.IO.File]::ReadAllText($resolvedDesc, [System.Text.Encoding]::UTF8)
    }

    # Unwrap PSObject NoteProperties (e.g., from Get-Content in PS 5.1) before ConvertTo-Json.
    $cleanTitle = if ($null -ne $Title) { [string]$Title.PSObject.BaseObject } else { "" }
    $cleanDesc = if ($null -ne $Description) { [string]$Description.PSObject.BaseObject } else { "" }

    $accessToken = Get-AccessToken
    $fileInfo = Get-Item -LiteralPath $VideoPath
    $totalBytes = [int64]$fileInfo.Length
    if ($totalBytes -le 0) { throw "Video file is empty." }

    $effectivePrivacy = $PrivacyStatus
    if ($PublishAt) { $effectivePrivacy = "private" }

    $statusObj = [ordered]@{
        privacyStatus           = $effectivePrivacy
        selfDeclaredMadeForKids = [bool]$MadeForKids
    }
    if ($PublishAt) { $statusObj.publishAt = $PublishAt }
    if ($ContainsSyntheticMedia) { $statusObj.containsSyntheticMedia = $true }

    $snippetObj = [ordered]@{
        title                = $cleanTitle
        description          = $cleanDesc
        categoryId           = $CategoryId
        defaultLanguage      = $Language
        defaultAudioLanguage = $Language
    }
    if ($Tags -and $Tags.Count -gt 0) {
        $snippetObj.tags = @($Tags | ForEach-Object { [string]$_.PSObject.BaseObject } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    }

    $metaJson = ([ordered]@{ snippet = $snippetObj; status = $statusObj }) | ConvertTo-Json -Depth 6
    $metaBytes = [System.Text.Encoding]::UTF8.GetBytes($metaJson)

    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $client = [System.Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromMinutes(15)

    try {
        $initUrl = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status"
        $initReq = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, $initUrl)
        $initReq.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new("Bearer", $accessToken)
        $initReq.Headers.Add("X-Upload-Content-Length", $totalBytes.ToString())
        $initReq.Headers.Add("X-Upload-Content-Type", "video/mp4")
        $initReq.Content = [System.Net.Http.ByteArrayContent]::new($metaBytes)
        $initReq.Content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("application/json; charset=utf-8")

        $initResp = $client.SendAsync($initReq).GetAwaiter().GetResult()
        $initBody = $initResp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        if (-not $initResp.IsSuccessStatusCode) {
            throw "Failed to initiate resumable upload ($($initResp.StatusCode)): $initBody"
        }
        $uploadUri = $initResp.Headers.Location.AbsoluteUri
        if (-not $uploadUri) { throw "YouTube API did not return resumable Location URI." }

        $chunkSize = 8 * 1024 * 1024
        $offset = [int64]0
        $fs = [System.IO.File]::OpenRead($fileInfo.FullName)
        $resultObj = $null
        try {
            $buffer = New-Object byte[] $chunkSize
            while ($offset -lt $totalBytes) {
                $toRead = [int][Math]::Min($chunkSize, $totalBytes - $offset)
                $read = 0
                while ($read -lt $toRead) {
                    $n = $fs.Read($buffer, $read, $toRead - $read)
                    if ($n -le 0) { break }
                    $read += $n
                }
                if ($read -le 0) { break }

                $chunkArr = $buffer
                if ($read -lt $buffer.Length) {
                    $chunkArr = New-Object byte[] $read
                    [Array]::Copy($buffer, 0, $chunkArr, 0, $read)
                }

                $endByte = $offset + $read - 1
                $putReq = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Put, $uploadUri)
                $putReq.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new("Bearer", $accessToken)
                $putReq.Content = [System.Net.Http.ByteArrayContent]::new($chunkArr)
                $putReq.Content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("video/mp4")
                $putReq.Content.Headers.ContentLength = $read
                $putReq.Content.Headers.Add("Content-Range", ("bytes {0}-{1}/{2}" -f $offset, $endByte, $totalBytes))

                $putResp = $client.SendAsync($putReq).GetAwaiter().GetResult()
                $code = [int]$putResp.StatusCode
                $putBody = $putResp.Content.ReadAsStringAsync().GetAwaiter().GetResult()

                if ($code -eq 308) {
                    $offset += $read
                    $pct = [Math]::Round(($offset / $totalBytes) * 100, 1)
                    Write-Host "UPLOAD_PROGRESS=$pct% ($offset/$totalBytes)"
                } elseif ($code -eq 200 -or $code -eq 201) {
                    $resultObj = $putBody | ConvertFrom-Json
                    Write-Host "UPLOAD_PROGRESS=100%"
                    break
                } else {
                    throw "Chunk upload failed ($code): $putBody"
                }
            }
        } finally {
            $fs.Dispose()
        }

        if (-not $resultObj) { throw "Upload ended without a final video resource response." }
        $newId = [string]$resultObj.id
        Write-Output ("UPLOAD_OK: VideoId={0} | URL=https://youtu.be/{0}" -f $newId)

        if ($CaptionPath) {
            $VideoId = $newId
            try {
                Invoke-CaptionUpload
            } catch {
                Write-Warning "CAPTION_WARN: $_"
            }
        }
        if ($ThumbnailPath) {
            $VideoId = $newId
            try {
                Invoke-ThumbnailUpload
            } catch {
                Write-Warning "THUMBNAIL_WARN: $_"
            }
        }
        return $resultObj
    } finally {
        $client.Dispose()
        $handler.Dispose()
    }
}

function Invoke-CaptionUpload {
    if (-not $VideoId) { throw "VideoId is required for -Action caption." }
    if (-not $CaptionPath -or -not (Test-Path -LiteralPath $CaptionPath)) {
        throw "CaptionPath not found: $CaptionPath"
    }
    $accessToken = Get-AccessToken
    $capMeta = ([ordered]@{
        snippet = [ordered]@{
            videoId  = $VideoId
            language = $Language
            name     = $CaptionName
            isDraft  = $false
        }
    }) | ConvertTo-Json -Depth 4
    $capBytes = [System.IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $CaptionPath).Path)

    $client = [System.Net.Http.HttpClient]::new()
    try {
        $multi = [System.Net.Http.MultipartContent]::new("related")
        $part1 = [System.Net.Http.ByteArrayContent]::new([System.Text.Encoding]::UTF8.GetBytes($capMeta))
        $part1.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("application/json; charset=utf-8")
        $part2 = [System.Net.Http.ByteArrayContent]::new($capBytes)
        $part2.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("application/octet-stream")
        $multi.Add($part1)
        $multi.Add($part2)

        $req = [System.Net.Http.HttpRequestMessage]::new(
            [System.Net.Http.HttpMethod]::Post,
            "https://www.googleapis.com/upload/youtube/v3/captions?uploadType=multipart&part=snippet"
        )
        $req.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new("Bearer", $accessToken)
        $req.Content = $multi

        $resp = $client.SendAsync($req).GetAwaiter().GetResult()
        $text = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        if (-not $resp.IsSuccessStatusCode) {
            throw "Caption upload failed ($($resp.StatusCode)): $text"
        }
        $obj = $text | ConvertFrom-Json
        Write-Output "CAPTION_OK: Id=$($obj.id) | VideoId=$VideoId | Lang=$Language"
    } finally {
        $client.Dispose()
    }
}

function Invoke-ThumbnailUpload {
    if (-not $VideoId) { throw "VideoId is required for -Action thumbnail." }
    if (-not $ThumbnailPath -or -not (Test-Path -LiteralPath $ThumbnailPath)) {
        throw "ThumbnailPath not found: $ThumbnailPath"
    }
    $accessToken = Get-AccessToken
    $ext = [System.IO.Path]::GetExtension($ThumbnailPath).ToLowerInvariant()
    $mime = if ($ext -eq ".png") { "image/png" } else { "image/jpeg" }
    $imgBytes = [System.IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $ThumbnailPath).Path)

    $client = [System.Net.Http.HttpClient]::new()
    try {
        $req = [System.Net.Http.HttpRequestMessage]::new(
            [System.Net.Http.HttpMethod]::Post,
            "https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=$([Uri]::EscapeDataString($VideoId))"
        )
        $req.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new("Bearer", $accessToken)
        $req.Content = [System.Net.Http.ByteArrayContent]::new($imgBytes)
        $req.Content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse($mime)

        $resp = $client.SendAsync($req).GetAwaiter().GetResult()
        $text = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        if (-not $resp.IsSuccessStatusCode) {
            throw "Thumbnail upload failed ($($resp.StatusCode)): $text"
        }
        Write-Output "THUMBNAIL_OK: VideoId=$VideoId"
    } finally {
        $client.Dispose()
    }
}

switch ($Action) {
    "help" {
        Write-Output "yt_api.ps1 Actions: status | setup | auth | channel | videos | analytics | verify | upload | update | caption | thumbnail | delete"
    }
    "status" {
        $hasSecret = Test-Path $SecretStorePath
        $hasToken = Test-Path $TokenStorePath
        Write-Output "CONFIG_DIR=$ConfigDir"
        Write-Output "CLIENT_SECRET_CONFIGURED=$hasSecret"
        Write-Output "OAUTH_TOKEN_STORED=$hasToken"
        if ($hasSecret) {
            $c = Get-ClientConfig
            $masked = if ($c.ClientId.Length -gt 16) { $c.ClientId.Substring(0, 12) + "..." + $c.ClientId.Substring($c.ClientId.Length - 8) } else { "***" }
            Write-Output "CLIENT_ID=$masked"
        }
        if ($hasToken) {
            $t = Get-Content -Raw -Encoding UTF8 $TokenStorePath | ConvertFrom-Json
            Write-Output "SCOPES=$($t.scope)"
            Write-Output "HAS_REFRESH_TOKEN=$(-not [string]::IsNullOrEmpty($t.refresh_token_dpapi))"
        }
    }
    "setup" { Invoke-Setup }
    "auth" { Invoke-Auth }
    "channel" {
        $tok = Get-AccessToken
        $res = Invoke-YtJsonGet "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true" $tok
        if (-not $res.items -or $res.items.Count -eq 0) {
            Write-Output "NO_CHANNEL_FOUND: Authorized Google account has no YouTube channel."
        } else {
            foreach ($ch in $res.items) {
                [PSCustomObject]@{
                    ChannelId       = $ch.id
                    Title           = $ch.snippet.title
                    CustomUrl       = $ch.snippet.customUrl
                    Subscribers     = $ch.statistics.subscriberCount
                    Views           = $ch.statistics.viewCount
                    Videos          = $ch.statistics.videoCount
                    UploadsPlaylist = $ch.contentDetails.relatedPlaylists.uploads
                } | Format-List
            }
        }
    }
    "videos" {
        $tok = Get-AccessToken
        $ch = Invoke-YtJsonGet "https://www.googleapis.com/youtube/v3/channels?part=contentDetails&mine=true" $tok
        $uploadsId = $ch.items[0].contentDetails.relatedPlaylists.uploads
        if (-not $uploadsId) { throw "Could not find uploads playlist." }
        $pl = Invoke-YtJsonGet ("https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId={0}&maxResults={1}" -f [Uri]::EscapeDataString($uploadsId), $MaxResults) $tok
        $ids = @($pl.items | ForEach-Object { $_.contentDetails.videoId }) -join ","
        if (-not $ids) { Write-Output "NO_VIDEOS_FOUND"; break }
        $vids = Invoke-YtJsonGet ("https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,status,contentDetails&id={0}" -f [Uri]::EscapeDataString($ids)) $tok
        $rows = $vids.items | ForEach-Object {
            [PSCustomObject]@{
                Id         = $_.id
                Privacy    = $_.status.privacyStatus
                UploadedAt = $_.snippet.publishedAt
                PublishAt  = $_.status.publishAt
                Duration   = $_.contentDetails.duration
                Views      = $_.statistics.viewCount
                Likes      = $_.statistics.likeCount
                Comments   = $_.statistics.commentCount
                Title      = $_.snippet.title
            }
        }
        ($rows | Format-Table -AutoSize | Out-String -Width 400).TrimEnd()
    }
    "analytics" {
        $tok = Get-AccessToken
        $endDt = (Get-Date).Date
        $startDt = $endDt.AddDays(-28)
        $uri = "https://youtubeanalytics.googleapis.com/v2/reports?ids=channel%3D%3DMINE&startDate=$($startDt.ToString('yyyy-MM-dd'))&endDate=$($endDt.ToString('yyyy-MM-dd'))&metrics=views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost"
        $res = Invoke-YtJsonGet $uri $tok
        $res | ConvertTo-Json -Depth 6
    }
    "verify" {
        if (-not $VideoId) { throw "VideoId is required for -Action verify." }
        $tok = Get-AccessToken
        $vids = Invoke-YtJsonGet ("https://www.googleapis.com/youtube/v3/videos?part=snippet,status,contentDetails,processingDetails&id={0}" -f [Uri]::EscapeDataString($VideoId)) $tok
        $out = foreach ($item in $vids.items) {
            $cap = Invoke-YtJsonGet ("https://www.googleapis.com/youtube/v3/captions?part=snippet&videoId={0}" -f [Uri]::EscapeDataString($item.id)) $tok
            [ordered]@{
                id                     = $item.id
                title                  = $item.snippet.title
                defaultLanguage        = $item.snippet.defaultLanguage
                defaultAudioLanguage   = $item.snippet.defaultAudioLanguage
                categoryId             = $item.snippet.categoryId
                tagsCount              = @($item.snippet.tags).Count
                descriptionLength      = ([string]$item.snippet.description).Length
                privacyStatus          = $item.status.privacyStatus
                publishAt              = $item.status.publishAt
                uploadStatus           = $item.status.uploadStatus
                madeForKids            = $item.status.madeForKids
                selfDeclaredMadeForKids = $item.status.selfDeclaredMadeForKids
                containsSyntheticMedia = $item.status.containsSyntheticMedia
                duration               = $item.contentDetails.duration
                definition             = $item.contentDetails.definition
                caption                = $item.contentDetails.caption
                processingStatus       = $item.processingDetails.processingStatus
                thumbnails             = $item.snippet.thumbnails
                captions               = @($cap.items | ForEach-Object {
                    [ordered]@{
                        id        = $_.id
                        language  = $_.snippet.language
                        name      = $_.snippet.name
                        status    = $_.snippet.status
                        trackKind = $_.snippet.trackKind
                    }
                })
            }
        }
        $out | ConvertTo-Json -Depth 6
    }
    "upload" { Invoke-ResumableVideoUpload | Out-Null }
    "update" {
        if (-not $VideoId) { throw "VideoId is required for -Action update." }
        $tok = Get-AccessToken
        $effectivePrivacy = $PrivacyStatus
        if ($PublishAt) { $effectivePrivacy = "private" }
        $statusObj = [ordered]@{
            privacyStatus           = $effectivePrivacy
            selfDeclaredMadeForKids = [bool]$MadeForKids
            embeddable              = $true
            publicStatsViewable     = $true
            license                 = "youtube"
        }
        if ($PublishAt) { $statusObj.publishAt = $PublishAt }
        if ($ContainsSyntheticMedia) { $statusObj.containsSyntheticMedia = $true }
        $bodyJson = ([ordered]@{ id = $VideoId; status = $statusObj }) | ConvertTo-Json -Depth 5
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($bodyJson)
        $client = [System.Net.Http.HttpClient]::new()
        try {
            $req = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Put, "https://www.googleapis.com/youtube/v3/videos?part=status")
            $req.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new("Bearer", $tok)
            $req.Content = [System.Net.Http.ByteArrayContent]::new($bytes)
            $req.Content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse("application/json; charset=utf-8")
            $resp = $client.SendAsync($req).GetAwaiter().GetResult()
            $txt = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            if (-not $resp.IsSuccessStatusCode) { throw "Video update failed ($($resp.StatusCode)): $txt" }
            $obj = $txt | ConvertFrom-Json
            Write-Output ("UPDATE_OK: VideoId={0} | Privacy={1} | PublishAt={2}" -f $obj.id, $obj.status.privacyStatus, $obj.status.publishAt)
        } finally {
            $client.Dispose()
        }
    }
    "caption" { Invoke-CaptionUpload }
    "thumbnail" { Invoke-ThumbnailUpload }
    "delete" {
        if (-not $VideoId) { throw "VideoId is required for -Action delete." }
        $tok = Get-AccessToken
        $client = [System.Net.Http.HttpClient]::new()
        try {
            $req = [System.Net.Http.HttpRequestMessage]::new(
                [System.Net.Http.HttpMethod]::Delete,
                ("https://www.googleapis.com/youtube/v3/videos?id={0}" -f [Uri]::EscapeDataString($VideoId))
            )
            $req.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new("Bearer", $tok)
            $resp = $client.SendAsync($req).GetAwaiter().GetResult()
            $txt = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            if (-not $resp.IsSuccessStatusCode) { throw "Video delete failed ($($resp.StatusCode)): $txt" }
            Write-Output "DELETE_OK: VideoId=$VideoId"
        } finally {
            $client.Dispose()
        }
    }
}
