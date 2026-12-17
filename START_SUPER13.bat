@echo off
title Super-13 v1.6.2 - Launcher
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" goto :FIRST_SETUP
if not exist ".venv\.super13_deps_v161" goto :FIRST_SETUP

if /i "%~1"=="--min" goto :RUN_MIN
start "" /min cmd /c "%~f0" --min
exit /b

:RUN_MIN
call ".venv\Scripts\activate.bat"
python server.py
exit /b

:FIRST_SETUP
echo ============================================================
echo   SUPER-13 // FIRST-TIME SETUP
echo   Do not close this window - progress is shown below.
echo ============================================================
echo.

where python >nul 2>&1
if errorlevel 1 goto :NO_PYTHON

if exist ".venv\Scripts\python.exe" goto :VENV_OK
echo [1/3] Creating isolated Python environment .venv ... approx 10 sec
python -m venv .venv
if errorlevel 1 goto :FAIL_VENV
goto :INSTALL_REQS

:VENV_OK
echo [1/3] Python environment .venv found. OK.

:INSTALL_REQS
call ".venv\Scripts\activate.bat"
echo.
echo [2/3] Installing core packages: FastAPI, Whisper, Edge-TTS ... approx 30-60 sec
python -m pip install --upgrade pip >nul 2>&1
pip install -r requirements.txt
if errorlevel 1 goto :FAIL_REQS

echo.
echo [3/3] Checking CPU PyTorch for Silero Voice ... approx 180 MB, 0 MB VRAM
python -c "import torch" >nul 2>&1
if not errorlevel 1 goto :TORCH_OK
echo       Downloading CPU-only PyTorch ... approx 30-90 sec
pip install torch --index-url https://download.pytorch.org/whl/cpu
if errorlevel 1 goto :FAIL_TORCH
goto :SETUP_DONE

:TORCH_OK
echo       PyTorch already installed. OK.

:SETUP_DONE
echo ok > ".venv\.super13_deps_v161"
echo.
echo ============================================================
echo   SETUP COMPLETE! Starting Super-13 Console...
echo   Next launches will start minimized automatically.
echo ============================================================
echo.
python server.py
if errorlevel 1 goto :FAIL_SERVER
exit /b

:NO_PYTHON
echo [ERROR] Python 3.10+ not found in PATH!
echo Install Python from https://www.python.org/downloads/ and check Add Python to PATH.
pause
exit /b 1

:FAIL_VENV
echo [ERROR] Failed to create .venv
pause
exit /b 1

:FAIL_REQS
echo [ERROR] Failed to install requirements.txt. Check internet connection.
pause
exit /b 1

:FAIL_TORCH
echo [ERROR] Failed to install CPU PyTorch.
pause
exit /b 1

:FAIL_SERVER
echo.
echo [ERROR] Server stopped with an error. See log above.
pause
exit /b 1
