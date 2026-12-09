@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" goto missing_venv

set "PY_EXE=%~dp0.venv\Scripts\python.exe"
if exist ".venv\pyvenv.cfg" (
    for /f "usebackq tokens=1,* delims==" %%A in (".venv\pyvenv.cfg") do (
        for /f "tokens=1" %%K in ("%%A") do if /i "%%K"=="home" (
            for /f "tokens=* delims= " %%V in ("%%B") do (
                if exist "%%V\python.exe" set "PY_EXE=%%V\python.exe"
            )
        )
    )
)

"%PY_EXE%" scripts\start_dev.py %*

echo.
echo [dev] Dev stack exited.
pause
exit /b 0

:missing_venv
echo [dev] .venv not found. Please create the virtual environment first.
pause
exit /b 1
