@echo off
rem NyxDiffusion on its own, with ComfyUI as the engine. See nyxdiffusion\standalone.py for the options,
rem for example: nyxdiffusion.bat --comfyui D:\ComfyUI --port 8190
setlocal
set "NX=%~dp0nyxdiffusion\standalone.py"
if defined NYXDIFFUSION_COMFYUI if exist "%NYXDIFFUSION_COMFYUI%\venv\Scripts\python.exe" (
  "%NYXDIFFUSION_COMFYUI%\venv\Scripts\python.exe" "%NX%" %*
  exit /b %ERRORLEVEL%
)
where py >nul 2>nul && (py -3 "%NX%" %* & exit /b %ERRORLEVEL%)
where python >nul 2>nul && (python "%NX%" %* & exit /b %ERRORLEVEL%)
for %%P in ("%~dp0..\..\..\ComfyUI\venv\Scripts\python.exe" "%~dp0..\..\ComfyUI\venv\Scripts\python.exe" "%~dp0..\ComfyUI\venv\Scripts\python.exe") do if exist %%P (%%P "%NX%" %* & exit /b %ERRORLEVEL%)
echo NyxDiffusion: no Python found. Set NYXDIFFUSION_COMFYUI to the ComfyUI folder, or install Python 3.9 or newer.
exit /b 2
