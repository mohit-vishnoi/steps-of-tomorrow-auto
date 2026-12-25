# Steps of Tomorrow — GitHub Free 100% Cloud Automation Guide

यह पूरा प्रोजेक्ट अब **GitHub Actions (Free Tier)** पर **स्मार्ट डेली चेक** के साथ चलने के लिए तैयार है:
- **रोज़ सुबह 05:00 AM IST** (`cron: '30 23 * * *'` UTC) एजेंट YouTube Data API v3 से चेक करता है कि **आज की तारीख़** में कोई वीडियो पहले से शेड्यूल या पब्लिश है या नहीं।
- अगर आज के लिए कोई वीडियो **पहले से शेड्यूल है** (जैसे अभी 1 जनवरी तक शेड्यूल है), तो वह **कुछ नहीं बनाता** और तुरंत बंद हो जाता है।
- जिस दिन आज के लिए **कोई वीडियो शेड्यूल नहीं मिलती** (जैसे 2 जनवरी को), उस दिन सुबह **05:00 AM IST** को ही नया Short बनाना शुरू करता है और चैनल के **वायरल टाइम** (आपके टॉप-व्यूज़ वाले वीडियो के समय से ऑटो-डिटेक्टेड, जैसे `17:00 IST`, या आपके द्वारा `VIRAL_TIME_IST` वेरिएबल में सेट किया गया समय) पर YouTube पर शेड्यूल कर देता है।
- **सभी विषयों के इमेजेस, BGM और साउंड इफेक्ट्स:** स्पेस हो, इतिहास, मोटिवेशन, कहानी, विज्ञान या कोई भी टॉपिक — एजेंट **Playwright हेडलेस क्रोमियम ब्राउज़र** व ओपन मीडिया API से हर टॉपिक की हाई-रिज़ॉल्यूशन इमेजेस, नए बैकग्राउंड म्यूज़िक (Mixkit / Internet Archive), और साउंड/ट्रांज़िशन इफेक्ट्स (Mixkit / Wikimedia / FFmpeg) खुद डाउनलोड कर सकता है (और `audio/` के लोकल ट्रैक्स का भी इस्तेमाल करता है)।

---

## शुरू से अंत तक बस ये 4 स्टेप करने हैं

### Step 1: Google Cloud OAuth Consent Screen को **"In Production"** करें *(सबसे ज़रूरी — सिर्फ़ 1 बार)*
1. इस डायरेक्ट लिंक पर क्लिक करें: **[Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience)** *(या क्लासिक पेज: [OAuth consent screen](https://console.cloud.google.com/apis/credentials/consent))*, ऊपर अपना YouTube API वाला प्रोजेक्ट चुनें।
2. **Publishing status** के नीचे **Publish App** (या **Push to production**) बटन दबाकर **Confirm** करें।
   *(अपने खुद के चैनल के लिए Google Verification सबमिट करने की ज़रूरत नहीं; ब्राउज़र में सिर्फ़ एक बार **Advanced → Go to app** क्लिक करके अनुमति देनी होती है।)*
3. अब अपने Windows PowerShell में नया स्थायी Refresh Token सेव करने के लिए यह कमांड चलाएँ:
   ```powershell
   powershell -ExecutionPolicy Bypass -File "C:\Users\pwdmo\antigravity\steps of tomorrow\.agents\skills\youtube-data-api\scripts\yt_api.ps1" -Action auth
   ```

---

### Step 2: GitHub पर नई Repository बनाएँ और फ़ाइलें डालें
1. [github.com/new](https://github.com/new) खोलें और `steps-of-tomorrow-auto` नाम से रिपॉज़िटरी बनाएँ (**Private** या **Public**)।
2. **तरीका A (PowerShell से 1 बार में Push):**
   ```powershell
   winget install --id Git.Git -e --source winget
   winget install --id GitHub.cli -e --source winget
   ```
   नया PowerShell खोलकर:
   ```powershell
   gh auth login
   cd "c:\Users\pwdmo\antigravity\steps of tomorrow"
   git init
   git add .
   git commit -m "Initial automated YouTube pipeline"
   gh repo create steps-of-tomorrow-auto --private --source=. --remote=origin --push
   ```
3. **तरीका B (Browser Upload):** `.github/`, `automation/`, `audio/`, `scripts/`, `.gitignore`, `requirements.txt`, `steps-of-tomorrow-logo.png`, और `GITHUB_AUTOMATION_SETUP.md` को सीधे GitHub पर अपलोड करें *(लोकल `.mp4`/`.srt` फ़ाइलें अपलोड न करें)*।

---

### Step 3: चारों GitHub Secrets डालें
- **तरीका A (`gh` CLI से एक कमांड में):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File ".\scripts\export_github_secrets.ps1" -PushWithGh
  ```
- **तरीका B (Browser से):** PowerShell में `powershell -ExecutionPolicy Bypass -File ".\scripts\export_github_secrets.ps1" -ShowValues` चलाकर चारों वैल्यू कॉपी करें और Repo की **Settings → Secrets and variables → Actions → New repository secret** में सेव करें:
  - `GEMINI_API_KEY`
  - `YT_CLIENT_ID`
  - `YT_CLIENT_SECRET`
  - `YT_REFRESH_TOKEN`

*(वैकल्पिक — यदि आप खुद का वायरल टाइम या बफ़र पक्का करना चाहें तो **Variables** टैब में `VIRAL_TIME_IST` जैसे `17:00` या `09:30` डाल सकते हैं; डिफ़ॉल्ट `auto` है।)*

---

### Step 4: पहला टेस्ट और रोज़ का ऑटोमेशन
- GitHub Repo में **Actions → Steps of Tomorrow Auto Producer → Run workflow** दबाकर टेस्ट करें (`dry_run: true` से बिना अपलोड किए वीडियो **Artifacts** में देख सकते हैं; `force_run: true` से आज शेड्यूल होने पर भी अतिरिक्त वीडियो बना सकते हैं)।
- इसके बाद GitHub Actions **8 सुबह के ऑफ़-पीक विंडोज़** (`04:41 AM` से `01:11 PM IST`) के बीच अपने-आप चेक करेगा — आज की तारीख़ खाली दिखी तो वीडियो बनाकर वायरल टाइम पर शेड्यूल कर देगा, वरना `SKIP_TODAY` पर चुपचाप बंद हो जाएगा। इसके साथ ही **रात को 2 ऑफ़-पीक विंडोज़** (`09:13 PM` व `09:47 PM IST`) पर दिन भर की पूरी रिपोर्ट (बने/शेड्यूल वीडियो, लाइव व्यूज़/लाइक्स/कमेंट्स व कल की तैयारी) ईमेल पर अपने-आप भेजी जाएगी *(मैनुअल `night_summary: true` से कभी भी टेस्ट कर सकते हैं)*।

---

### वैकल्पिक: 100% सटीक 05:00 AM IST फ्री क्लाउड ट्रिगर (लैपटॉप बंद रहने पर भी)
GitHub के फ्री क्रॉन शेड्यूल में कभी-कभी देरी हो सकती है। ठीक **05:00 AM IST** पर बिना लैपटॉप के ट्रिगर करने के लिए आप मुफ्त में इनमें से कोई भी एक विकल्प जोड़ सकते हैं:

1. **GitHub Fine-grained PAT बनाएँ (1 बार):** [GitHub Tokens](https://github.com/settings/tokens?type=beta) पर जाकर केवल `steps-of-tomorrow-auto` रिपॉज़िटरी के लिए **Actions: Read and write** परमिशन वाला टोकन बनाएँ।
2. **विकल्प A — Google Apps Script (आपका मौजूदा Google अकाउंट, 100% फ्री):** [script.google.com](https://script.google.com) पर नया प्रोजेक्ट बनाकर नीचे दिया कोड पेस्ट करें, `GITHUB_TOKEN` में अपना टोकन डालें, और **Triggers (घड़ी आइकन) → Add Trigger → Time-driven → Day timer → 5am to 6am (Asia/Kolkata)** चुनें:
   ```javascript
   function triggerAutoVideo() {
     UrlFetchApp.fetch(
       "https://api.github.com/repos/mohit-vishnoi/steps-of-tomorrow-auto/actions/workflows/auto-video.yml/dispatches",
       {
         method: "post",
         headers: {
           Authorization: "Bearer YOUR_FINE_GRAINED_GITHUB_PAT",
           Accept: "application/vnd.github+json",
           "X-GitHub-Api-Version": "2022-11-28"
         },
         contentType: "application/json",
         payload: JSON.stringify({ ref: "main" })
       }
     );
   }
   ```
3. **विकल्प B — cron-job.org (100% फ्री, सटीक मिनट):** [cron-job.org](https://cron-job.org) पर रोज़ `05:00` (`Asia/Kolkata`) का `POST` जॉब बनाएँ:
   - **URL:** `https://api.github.com/repos/mohit-vishnoi/steps-of-tomorrow-auto/actions/workflows/auto-video.yml/dispatches`
   - **Headers:** `Authorization: Bearer YOUR_FINE_GRAINED_GITHUB_PAT`, `Accept: application/vnd.github+json`, `User-Agent: cron-job-trigger`, `Content-Type: application/json`
   - **Request Body:** `{"ref":"main"}`

---

### वैकल्पिक: HD मोशन वीडियो (Pexels / Pixabay) और WhatsApp अलर्ट Secrets जोड़ना
1. **Pexels & Pixabay Stock Video B-Roll (फ्री):**
   - [Pexels API](https://www.pexels.com/api/new/) और [Pixabay API](https://pixabay.com/api/docs/) से फ्री API Key लेकर GitHub Repo की **Settings → Secrets → Actions** में `PEXELS_API_KEY` और `PIXABAY_API_KEY` नाम से सेव करें।
2. **Gmail पर सुबह-शाम की पूरी रिपोर्ट व पल-पल अपडेट पाना (100% फ्री):**
   - [Google App Passwords](https://myaccount.google.com/apppasswords) पर जाकर 16-अक्षरों का App Password बनाएँ *(2-Step Verification चालू होना ज़रूरी है)*।
   - फिर GitHub Repo की **Settings → Secrets → Actions** में ये Secrets जोड़ें:
     - `GMAIL_USER`: आपका Gmail पता (जैसे `yourname@gmail.com`)
     - `GMAIL_APP_PASSWORD`: बनाया गया 16-अक्षरों का App Password
     - *(वैकल्पिक)* `EMAIL_TO`: यदि किसी दूसरे ईमेल पर रिपोर्ट पाना चाहें (खाली छोड़ने पर `GMAIL_USER` पर ही आएगी)
     - *(वैकल्पिक)* `EMAIL_WEBHOOK_URL`: यदि App Password के बजाय Google Apps Script Web App (`MailApp.sendEmail`) इस्तेमाल करना चाहें
3. **Telegram पर पल-पल के इंस्टेंट अलर्ट पाना (100% फ्री, अनलिमिटेड):**
   - Telegram में `@BotFather` से `/newbot` द्वारा बॉट बनाएँ, बॉट को एक बार **Start** / `Hi` भेजें, और GitHub Repo की **Settings → Secrets → Actions** में दो Secrets जोड़ें:
     - `TELEGRAM_BOT_TOKEN`: BotFather से मिला HTTP API Token
     - `TELEGRAM_CHAT_ID`: आपकी Telegram Chat ID (`getUpdates` से प्राप्त)
4. **WhatsApp पर अपने-आप वीडियो अपलोड व QA रिपोर्ट पाना (फ्री CallMeBot / Cloud API):**
   - अपने WhatsApp से CallMeBot के नंबर पर `"I allow callmebot to send me messages"` भेजकर फ्री `apikey` प्राप्त करें ([CallMeBot WhatsApp गाइड](https://www.callmebot.com/blog/free-api-whatsapp-messages/))।
   - फिर GitHub Repo की **Settings → Secrets → Actions** में दो Secrets जोड़ें:
     - `WHATSAPP_PHONE`: आपका नंबर देश कोड के साथ बिना `+` के (जैसे `9198XXXXXXXX`)
     - `WHATSAPP_CALLMEBOT_KEY`: CallMeBot से मिली API Key
