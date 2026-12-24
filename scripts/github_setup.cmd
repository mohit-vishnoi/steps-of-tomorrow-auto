@echo off
setlocal EnableExtensions

set "GH_ACCESSIBLE_PROMPTER=enabled"
set "GH_SPINNER_DISABLED=yes"
set "GH_ACCESSIBLE_COLORS=enabled"
set "PATH=%PATH%;C:\Program Files\Git\cmd;C:\Program Files\GitHub CLI"
set "ROOT_DIR=C:\Users\pwdmo\antigravity\steps of tomorrow"

cd /d "%ROOT_DIR%"
if errorlevel 1 (
    echo ERROR: Project folder nahi mila: %ROOT_DIR%
    goto fail
)

echo.
echo === Steps of Tomorrow - GitHub Setup via CMD ===
echo.

git --version >nul 2>&1
if errorlevel 1 (
    echo ERROR: git command nahi mila. CMD band karke dobara kholen ya Git install karein.
    goto fail
)

gh --version >nul 2>&1
if errorlevel 1 (
    echo ERROR: gh command nahi mila. CMD band karke dobara kholen ya GitHub CLI install karein.
    goto fail
)

echo Step 1 of 5: Local YouTube aur Gemini credentials check ho rahe hain...
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT_DIR%\scripts\export_github_secrets.ps1"
if errorlevel 1 (
    echo ERROR: Local YouTube ya Gemini credentials verify nahi hue.
    goto fail
)

echo.
echo Step 2 of 5: GitHub login check ho raha hai...
gh auth status >nul 2>&1
if not errorlevel 1 goto check_scopes

echo.
echo Ab GitHub login shuru hoga.
echo Screen par ek 8-akshar ka one-time code dikhega jo clipboard mein copy ho jaayega.
echo Bas Enter dabaayein. Browser khulne par Ctrl+V karke code paste karein aur Authorize karein.
echo.
gh auth login --hostname github.com --git-protocol https --scopes workflow --web --clipboard
if errorlevel 1 (
    echo ERROR: GitHub login poora nahi hua. Kripya script dobara run karein.
    goto fail
)

:check_scopes
gh auth status 2>&1 | findstr /i "Token scopes" | findstr /i "workflow" >nul
if not errorlevel 1 goto setup_git_auth

echo.
echo GitHub Actions workflow permission add karne ke liye browser authorization zaroori hai.
echo Enter dabaane par code clipboard mein copy hoga. Browser mein Ctrl+V karke Authorize karein.
echo.
gh auth refresh --hostname github.com --scopes workflow --clipboard
if errorlevel 1 (
    echo ERROR: Workflow scope add nahi ho paaya.
    goto fail
)

:setup_git_auth
gh auth setup-git --hostname github.com >nul 2>&1

set "GH_LOGIN="
set "GH_ID="
for /f "usebackq delims=" %%A in (`gh api user --jq ".login" 2^>nul`) do set "GH_LOGIN=%%A"
for /f "usebackq delims=" %%A in (`gh api user --jq ".id" 2^>nul`) do set "GH_ID=%%A"

if "%GH_LOGIN%"=="" (
    echo ERROR: GitHub user profile nahi mili. gh auth status check karein.
    goto fail
)

echo Logged in as GitHub user: %GH_LOGIN%

echo.
echo Step 3 of 5: Git identity aur local repository taiyar ki ja rahi hai...

set "CUR_NAME="
for /f "usebackq delims=" %%A in (`git config user.name 2^>nul`) do set "CUR_NAME=%%A"
if not defined CUR_NAME (
    git config --global user.name "%GH_LOGIN%"
    echo Git user.name set to %GH_LOGIN%
)

set "CUR_EMAIL="
for /f "usebackq delims=" %%A in (`git config user.email 2^>nul`) do set "CUR_EMAIL=%%A"
if defined CUR_EMAIL goto init_repo

if not "%GH_ID%"=="" (
    git config --global user.email "%GH_ID%+%GH_LOGIN%@users.noreply.github.com"
    echo Git user.email set to %GH_ID%+%GH_LOGIN%@users.noreply.github.com
    goto init_repo
)

:ask_email
set "INPUT_EMAIL="
echo Apna GitHub email address likh kar Enter dabaayein:
set /p "INPUT_EMAIL="
if "%INPUT_EMAIL%"=="" goto ask_email
git config --global user.email "%INPUT_EMAIL%"

:init_repo
if not exist ".git" (
    git init -b main
    if errorlevel 1 (
        echo ERROR: git init fail ho gaya.
        goto fail
    )
)

git add -A
if errorlevel 1 (
    echo ERROR: git add fail ho gaya.
    goto fail
)

git diff --cached --quiet
if errorlevel 1 (
    git commit -m "Setup Steps of Tomorrow YouTube automation"
    if errorlevel 1 (
        echo ERROR: git commit fail ho gaya.
        goto fail
    )
) else (
    echo Koi naya file change commit karne ke liye nahi hai.
)

git rev-parse --verify HEAD >nul 2>&1
if errorlevel 1 (
    echo ERROR: Koi git commit nahi mila.
    goto fail
)

git remote get-url origin >nul 2>&1
if not errorlevel 1 goto push_existing

:ask_repo_name
set "REPO_NAME=steps-of-tomorrow-auto"
set "INPUT_REPO="
echo.
echo Nayi private GitHub repository ka naam likhein, ya seedha Enter dabaayein (default: steps-of-tomorrow-auto):
set /p "INPUT_REPO="
if not "%INPUT_REPO%"=="" set "REPO_NAME=%INPUT_REPO%"

gh repo view "%GH_LOGIN%/%REPO_NAME%" >nul 2>&1
if errorlevel 1 goto create_new_repo

echo.
echo Repository %GH_LOGIN%/%REPO_NAME% pehle se maujood hai.
set "USE_EXISTING="
echo Ismein code push karne ke liye Y likh kar Enter dabaayein, ya naya naam dene ke liye N likhein:
set /p "USE_EXISTING="
if /i not "%USE_EXISTING%"=="Y" goto ask_repo_name

git remote add origin "https://github.com/%GH_LOGIN%/%REPO_NAME%.git"
git branch -M main
git push -u origin main
if errorlevel 1 (
    echo ERROR: Push fail ho gaya.
    goto fail
)
goto push_secrets

:create_new_repo
echo.
echo Private repository %GH_LOGIN%/%REPO_NAME% banakar code push ho raha hai...
gh repo create "%REPO_NAME%" --private --source=. --remote=origin --push
if errorlevel 1 (
    echo ERROR: Repository create ya push fail ho gaya.
    goto fail
)
goto push_secrets

:push_existing
echo.
echo Existing repository par code push ho raha hai...
git branch -M main
git push -u origin main
if errorlevel 1 (
    echo ERROR: git push fail ho gaya.
    goto fail
)

:push_secrets
echo.
echo Step 4 of 5: GitHub Secrets upload ho rahe hain...
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT_DIR%\scripts\export_github_secrets.ps1" -PushWithGh
if errorlevel 1 (
    echo ERROR: GitHub Secrets upload karne mein problem aayi.
    goto fail
)

echo.
echo Uploaded Secrets List:
gh secret list
if errorlevel 1 (
    echo WARNING: gh secret list nahi dikh paaya.
)

echo.
echo Step 5 of 5: Kya aap abhi GitHub Actions par Dry Run test chalana chahte hain?
echo Isse YouTube par video upload nahi hoga, sirf automation test hoga.
set "RUN_DRY="
echo Y likh kar Enter dabaayein test chalane ke liye, ya N likhein skip karne ke liye:
set /p "RUN_DRY="
if /i not "%RUN_DRY%"=="Y" goto done

echo.
echo Workflow trigger karne ke liye 3 second intezaar kiya ja raha hai...
ping -n 4 127.0.0.1 >nul
gh workflow run auto-video.yml -f video_type=short -f force_run=true -f dry_run=true
if errorlevel 1 (
    echo Pahli koshish par workflow index ho raha tha, 5 second baad dobara koshish ho rahi hai...
    ping -n 6 127.0.0.1 >nul
    gh workflow run auto-video.yml -f video_type=short -f force_run=true -f dry_run=true
)
if errorlevel 1 (
    echo WARNING: Workflow trigger abhi nahi hua. Thodi der baad chalayein:
    echo gh workflow run auto-video.yml -f video_type=short -f force_run=true -f dry_run=true
    goto done
)

echo Workflow trigger ho gaya! 5 second baad status check ho raha hai...
ping -n 6 127.0.0.1 >nul
gh run list --workflow=auto-video.yml --limit 3
echo.
echo Live progress dekhne ke liye CMD mein chalayein: gh run watch

:done
echo.
echo === Setup Complete! ===
echo Ab roz subah 5:00 AM IST par GitHub Actions apne aap check karega.
echo.
pause
exit /b 0

:fail
echo.
echo Setup beech mein ruk gaya. Upar diya gaya ERROR message dekhen.
echo.
pause
exit /b 1
