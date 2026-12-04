@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Tank Cricket Arena - Micro Diorama Battle Server

cd /d "%~dp0"

if not "%~1"=="" set "PORT=%~1"
if "%PORT%"=="" set "PORT=3000"

set "NODE_EXE="
for /f "delims=" %%I in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%I"
if not defined NODE_EXE if exist "C:\Dev\Node\node.exe" set "NODE_EXE=C:\Dev\Node\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LocalAppData%\Programs\nodejs\node.exe" set "NODE_EXE=%LocalAppData%\Programs\nodejs\node.exe"

if defined NODE_EXE goto :node_ok
echo.
echo [错误] 未找到 Node.js 运行环境，需要 Node.js 20 或以上版本。
echo 请确认已将 node.exe 加入 PATH，或安装至 C:\Dev\Node\node.exe 后重试。
echo.
pause
exit /b 1

:node_ok
echo ====================================================================
echo   电子斗蛐蛐：微缩立体坦克竞技场 (Tank Cricket Arena)
echo   100%% 离线零依赖 · WebGL 微缩手办沙盘 · 10 类战术空投 · 动态天气
echo ====================================================================
echo   Node 运行时 : %NODE_EXE%
echo   大屏观战页  : http://127.0.0.1:%PORT%/arena.html
echo   坦克工作台  : http://127.0.0.1:%PORT%/
"%NODE_EXE%" -e "const os=require('os');const p=process.env.PORT||'3000';const skip=/vethernet|wsl|hyper-v|vmware|virtualbox|loopback|tailscale|clash|mihomo|sing-box|tun|tap|zerotier|wireguard/i;const ips=[];for(const [n,list] of Object.entries(os.networkInterfaces())){if(skip.test(n))continue;for(const a of list||[]){if(a.family==='IPv4'&&!a.internal&&!a.address.startsWith('169.254.')&&!a.address.startsWith('198.18.')&&!a.address.startsWith('198.19.'))ips.push(a.address);}}ips.sort((a,b)=>(b.startsWith('192.168.')?2:b.startsWith('10.')?1:0)-(a.startsWith('192.168.')?2:a.startsWith('10.')?1:0));if(ips[0]){console.log('  局域网观战  : http://'+ips[0]+':'+p+'/arena.html');console.log('  局域网工作台: http://'+ips[0]+':'+p+'/');}"
echo --------------------------------------------------------------------
echo   提示：服务器就绪后将自动打开大屏观战页；按 Ctrl+C 可停止服务。
echo ====================================================================
echo.

if "%NO_BROWSER%"=="1" goto :launch_server
start "" /b "%NODE_EXE%" -e "const net=require('net'),cp=require('child_process');const p=Number(process.env.PORT)||3000;let left=50;(function probe(){const s=net.connect(p,'127.0.0.1',()=>{s.end();cp.spawn('cmd.exe',['/c','start','','http://127.0.0.1:'+p+'/arena.html'],{stdio:'ignore',detached:true}).unref();});s.on('error',()=>{s.destroy();if(--left>0)setTimeout(probe,200);});})();"

:launch_server
"%NODE_EXE%" "src/server/main.js"
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" exit /b 0
echo.
echo [提示] 服务器异常退出（退出码 %EXIT_CODE%）。如端口 %PORT% 被占用，可传入其他端口：start-arena.bat 3001
pause
exit /b %EXIT_CODE%
