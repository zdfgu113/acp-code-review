@echo off
setlocal
cd /d "C:\Users\ZJS\.qoderworkcn\workspace\mqt56tzktvzgdiw5\acp-code-review"
call node_modules\.bin\pm2.cmd resurrect
echo [%date% %time%] PM2 resurrect completed >> "C:\Users\ZJS\.pm2\startup.log"
