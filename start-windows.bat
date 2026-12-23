@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js غير مثبت. ثبّته من https://nodejs.org ثم أعد التشغيل. & pause & exit /b 1)
echo تشغيل خدمة جلب رادار المنافسات... اترك هذه النافذة مفتوحة.
echo الرابط للمنصة: http://localhost:8787/data.json
node radar-feed.mjs --serve
pause
