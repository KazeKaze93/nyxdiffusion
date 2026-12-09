@echo off
rem NyxxWorks on its own, with ComfyUI as the engine. See nyxxworks\standalone.py for the options,
rem for example: nyxxworks.bat --comfyui D:\ComfyUI --port 8190
setlocal
set "NX=%~dp0nyxxworks\standalone.py"
if defined NYXXWORKS_COMFYUI if exist "%NYXXWORKS_COMFYUI%\venv\Scripts\python.exe" (
  "%NYXXWORKS_COMFYUI%\venv\Scripts\python.exe" "%NX%" %*
  exit /b %ERRORLEVEL%
)
where py >nul 2>nul && (py -3 "%NX%" %* & exit /b %ERRORLEVEL%)
where python >nul 2>nul && (python "%NX%" %* & exit /b %ERRORLEVEL%)
for %%P in ("%~dp0..\..\..\ComfyUI\venv\Scripts\python.exe" "%~dp0..\..\ComfyUI\venv\Scripts\python.exe" "%~dp0..\ComfyUI\venv\Scripts\python.exe") do if exist %%P (%%P "%NX%" %* & exit /b %ERRORLEVEL%)
echo NyxxWorks: no Python found. Set NYXXWORKS_COMFYUI to the ComfyUI folder, or install Python 3.9 or newer.
exit /b 2
