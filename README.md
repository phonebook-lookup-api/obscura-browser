# Obscura Browser — سحب اتصالات الموقع و الـ API

موقع بمتصفح حقيقي تتحكم فيه، يسحب كل اتصالات الموقع لحظة بلحظة — مو فحص جاهز ولا لقطة من خدمة خارجية.

## وش يسوي؟
1. تدخل رابط في الموقع وتضغط "افتح الموقع"
2. الموقع يفتح الرابط في متصفح Obscura الحقيقي (Rust، بدون Chromium، عبر CDP)
3. تشوف الموقع حي في الصورة (تتحدث كل ثانية) وتضغط عليه بالماوس، تكتب فيه، تبحث فيه
4. كل طلب يطلع من الصفحة يظهر مباشرة في قائمة الاتصالات: الميثود، الحالة، النوع (Document / Script / XHR / Fetch / Image...)، الهيدرز، وبيانات الطلب والرد
5. تصدّر كل شيء بصيغة بايثون `requests.py` — جاهز تبني عليه أدوات تعمل نفس الموقع

هذا هو اللي يخليك تكتشف الـ API: افتح الموقع، سوِّ الحركة اللي تبيها (بحث، تسجيل دخول، ضغطة زر)، وشوف أي طلب XHR/Fetch طلع، واضغط عليه تشوف هيدرزه وبياناته ورده — وانسخه في أداتك.

## التشغيل — أمر واحد، بدون مكتبات
```bash
# 1) حمّل ثنائي Obscura وضعه بجانب server.js
# https://github.com/h4ckf0r0day/obscura/releases
# Linux x86_64: obscura-x86_64-linux.tar.gz  →  فكّه وخذ ملف obscura
# (أو: OBSCURA_BIN=/path/to/obscura)

# 2) شغّل (Node 22+ فقط، لا npm install)
node server.js

# 3) افتح
http://localhost:3000
```

## تسجيل الدخول
للمواقع اللي تحتاج دخول — من واجهة الموقع نفسه:
```
رابط صفحة الدخول + اسم المستخدم + كلمة المرور → تسجيل الدخول 🔐
```
المتصفح يعبّي الحقول **بكتابة حقيقية** (Input.insertText — مواقع React لا تقبل تعيين value بالجافاسكربت، زر البحث يبقى معطّلاً)، يضغط دخول، والجلسة (الكوكيز) تبقى محفوظة في المتصفح، وكل طلب بعده يطلع مسجّل دخول. زر "الكوكيز 🍪" يعرض الجلسة، و `/api/cookies` يسترجع جلسة محفوظة.
مُختبر حي: `quotes.toscrape.com/login` بحساب `admin/admin` → دخل بنجاح، انتقل إلى `/`، وكوكي `session` فيه `username: admin`.

أو ادخل يدوياً: اضغط على حقل الدخول في الصورة واكتب بياناتك — نفس النتيجة.

## مثال حي: Tellwhoo.com
انظر `tellwhoo/ANALYSIS.md` — سحبنا اتصالاته حياً: `/api/config/public` (الخطط والأسعار)، `/api/detected-country` (مشفر)، `/auth/check-login` (مفتاح حمولة يتبدل كل 15 دقيقة). طلب البحث نفسه لم يظهر في الشبكة — يحتاج reCAPTCHA + حمولة مشفرة، لذلك الأداة المثيلة تُبنى على قاعدة بياناتك (PhoneBook/Dalily) لا على نسخ API موقعهم.

## كيف يعمل تقنياً؟
- `server.js` يشغّل `obscura serve --port 9223`
- يتصل به عبر Chrome DevTools Protocol (WebSocket)
- يفعّل `Page.enable` + `Network.enable` + `Runtime.enable`
- `Network.requestWillBeSent` → كل طلب، `responseReceived` → الحالة، `loadingFinished` + `Network.getResponseBody` → جسم رد الـ API
- `Page.captureScreenshot` كل ثانية → الصورة الحية
- ضغطتك على الصورة → `Input.dispatchMouseEvent` + `elementFromPoint().click()`
- كتابتك → `Input.insertText`، وبحثك → تعبئة حقل البحث + Enter

## الملفات
- `server.js` — الخادم + CDP + الـ API كاملاً
- `public/index.html` — واجهة الموقع (عربي RTL)
- `Dockerfile` — للنشر على Railway / VPS

## النشر (Railway)
```bash
railway up
# أو Docker:
docker build -t obscura-browser .
docker run -p 3000:3000 obscura-browser
```

## مختبر حي
على `news.ycombinator.com`: التقط 6 طلبات (Document + CSS + JS + 3 صور) ولقطة PNG 1280×720، وبأمر `goto https://example.com` التقط طلباته وصار 8 طلبات من دومينين — والتصدير بصيغة بايثون يعمل (`from requests import REQUESTS`).
