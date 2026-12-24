---
name: youtube-data-api
description: >-
  Connect to and call the YouTube Data API v3 using OAuth 2.0 Desktop credentials
  for the Steps of Tomorrow channel. Use when the user asks to upload videos,
  attach subtitles or thumbnails, schedule releases, or fetch channel and video
  statistics directly via YouTube Data API v3.
---

# YouTube Data API v3 Integration

Direct PowerShell + .NET integration (`scripts/yt_api.ps1`) for **YouTube Data API v3** with PKCE `S256` loopback OAuth 2.0, DPAPI-encrypted refresh token storage, chunked resumable uploads, `.srt` captions, custom thumbnails, and channel/video analytics lookup.

## Credentials & Token Storage

Credentials and tokens are stored outside the project workspace in:
- Client secrets JSON: `%USERPROFILE%\.config\youtube-data-api\client_secret.json`
- Encrypted OAuth token cache: `%USERPROFILE%\.config\youtube-data-api\token.json`

Never commit or copy `client_secret.json` or `token.json` into the workspace folder.

## One-Time Google Cloud Setup

1. Open Google Cloud Console and select/create a project (e.g., `Steps-of-Tomorrow-YT`).
2. Enable **YouTube Data API v3** (`youtube.googleapis.com`).
3. Configure **Google Auth Platform / OAuth consent screen**:
   - Audience: **External**, Testing status, add your channel Google email under **Test users**.
   - Scopes: `youtube.upload`, `youtube.force-ssl`, `youtube.readonly`.
4. Create an **OAuth Client ID** of type **Desktop app** and download the JSON file.
5. Save/import it with:
   ```powershell
   powershell -ExecutionPolicy Bypass -File ".\.agents\skills\youtube-data-api\scripts\yt_api.ps1" -Action setup -ClientSecretPath "C:\path\to\client_secret.json"
   ```
6. Run interactive OAuth consent (opens default browser to authorize the **Steps of Tomorrow** channel):
   ```powershell
   powershell -ExecutionPolicy Bypass -File ".\.agents\skills\youtube-data-api\scripts\yt_api.ps1" -Action auth
   ```

## Operations

### Verify Channel & Connection
```powershell
powershell -ExecutionPolicy Bypass -File ".\.agents\skills\youtube-data-api\scripts\yt_api.ps1" -Action channel
```

### List Recent Videos & Metrics
```powershell
powershell -ExecutionPolicy Bypass -File ".\.agents\skills\youtube-data-api\scripts\yt_api.ps1" -Action videos -MaxResults 15
```

### Upload Video (with Optional Thumbnail, Captions & Schedule)
```powershell
powershell -ExecutionPolicy Bypass -File ".\.agents\skills\youtube-data-api\scripts\yt_api.ps1" `
  -Action upload `
  -VideoPath ".\my-video.mp4" `
  -Title "Video Title" `
  -DescriptionPath ".\metadata-desc.txt" `
  -Tags @("space hindi","astronomy") `
  -CategoryId "28" `
  -Language "hi" `
  -ContainsSyntheticMedia `
  -PrivacyStatus "private" `
  -PublishAt "2026-12-24T17:00:00+05:30" `
  -CaptionPath ".\subtitles.srt" `
  -ThumbnailPath ".\thumb.jpg"
```

> [!NOTE]
> When `-PublishAt` (ISO-8601) is specified, `privacyStatus` is automatically set to `private` as required by YouTube Data API v3 so the video publishes automatically at the scheduled time.
