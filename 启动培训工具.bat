@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动【课程实战挑战平台】...
echo 启动后将自动在浏览器打开控制台入口（http://localhost:3000）
echo.
start "" "http://localhost:3000"
node server/index.js
pause
