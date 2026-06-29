@echo off
setlocal enabledelayedexpansion

pushd "%~dp0" >nul || (
    echo Could not switch to the ModHub project folder.
    pause
    exit /b 1
)

set "ROOT=%CD%"
set "PROJECT=%ROOT%\ModHub.csproj"
set "ARTIFACTS_DIR=%ROOT%\artifacts"
set "PUBLISH_DIR=%ARTIFACTS_DIR%\single-file-publish"
set "RELEASE_DIR=%ROOT%\Release"
set "WEBSITE_DIR=%ROOT%\GithubWebsite"
set "EXE_NAME=ModHub.exe"
set "RELEASE_EXE=%RELEASE_DIR%\%EXE_NAME%"
set "WEBSITE_EXE=%WEBSITE_DIR%\%EXE_NAME%"
set "VERSION_FILE=https://raw.githubusercontent.com/modhub1/modhub1.github.io/refs/heads/main/version"
set "DOWNLOAD_URL_FILE=https://raw.githubusercontent.com/modhub1/modhub1.github.io/refs/heads/main/downloadURL"
set "DOWNLOAD_URL=https://www.dropbox.com/scl/fi/0cil594n0z6cqd34qch41/ModHub.exe?rlkey=f6lilad1tp083azhyb5o3qnfi&st=8jidgizn&dl=1"

echo.
echo Rebuilding ModHub single-file release...
echo Project: %PROJECT%
echo.

where dotnet >nul 2>nul
if errorlevel 1 (
    set "FAIL_MESSAGE=dotnet was not found. Install the .NET SDK or add dotnet to PATH."
    goto :Fail
)

if not exist "%PROJECT%" (
    set "FAIL_MESSAGE=Could not find ModHub.csproj."
    goto :Fail
)

call :ReadVersion || goto :Fail
call :CloseRunningApp || goto :Fail
call :EnsureIcon || goto :Fail
call :CleanPath "%PUBLISH_DIR%" || goto :Fail
call :PrepareReleaseDir || goto :Fail

mkdir "%PUBLISH_DIR%" || (
    set "FAIL_MESSAGE=Could not create publish folder."
    goto :Fail
)

dotnet restore "%PROJECT%" --runtime win-x64 --verbosity minimal
if errorlevel 1 (
    set "FAIL_MESSAGE=Restore failed."
    goto :Fail
)

dotnet clean "%PROJECT%" --configuration Release --runtime win-x64 --verbosity minimal
if errorlevel 1 (
    set "FAIL_MESSAGE=Clean failed."
    goto :Fail
)

dotnet publish "%PROJECT%" ^
    --configuration Release ^
    --runtime win-x64 ^
    --self-contained true ^
    --output "%PUBLISH_DIR%" ^
    -p:PublishSingleFile=true ^
    -p:IncludeNativeLibrariesForSelfExtract=true ^
    -p:EnableCompressionInSingleFile=true ^
    -p:PublishTrimmed=false ^
    -p:DebugType=None ^
    -p:DebugSymbols=false

if errorlevel 1 (
    set "FAIL_MESSAGE=Publish failed."
    goto :Fail
)

if not exist "%PUBLISH_DIR%\%EXE_NAME%" (
    set "FAIL_MESSAGE=Publish did not create %EXE_NAME%."
    goto :Fail
)

copy /y "%PUBLISH_DIR%\%EXE_NAME%" "%RELEASE_EXE%" >nul
if errorlevel 1 (
    set "FAIL_MESSAGE=Could not copy %EXE_NAME% to the Release folder."
    goto :Fail
)

call :UpdateWebsiteCopy || goto :Fail

call :CleanPath "%PUBLISH_DIR%"
rmdir "%ARTIFACTS_DIR%" >nul 2>nul

for /f %%A in ('dir /b /a-d "%RELEASE_DIR%" ^| find /c /v ""') do set "FILE_COUNT=%%A"
if not "%FILE_COUNT%"=="1" (
    set "FAIL_MESSAGE=Release folder should contain only one file, but contains %FILE_COUNT%."
    goto :Fail
)

echo.
echo Done.
echo Release file:
echo %RELEASE_EXE%
echo.
echo Website download copy:
echo %WEBSITE_EXE%
echo.
echo Release reminder:
echo 1. Upload the rebuilt EXE to Dropbox or your chosen file host.
echo 2. Change the GitHub version file to exactly:
echo(!APP_VERSION!
echo.
echo Version file:
echo %VERSION_FILE%
echo.
echo 3. Change the GitHub downloadURL file to exactly:
echo(!DOWNLOAD_URL!
echo.
echo downloadURL file:
echo %DOWNLOAD_URL_FILE%
echo.
goto :End

:ReadVersion
for /f "tokens=3 delims=<>" %%V in ('findstr /i /c:"<Version>" "%PROJECT%"') do (
    set "APP_VERSION=%%V"
    exit /b 0
)
set "FAIL_MESSAGE=Could not read the app version from ModHub.csproj."
exit /b 1

:CloseRunningApp
tasklist /fi "imagename eq %EXE_NAME%" 2>nul | find /i "%EXE_NAME%" >nul
if not errorlevel 1 (
    echo Closing running %EXE_NAME% so it can be rebuilt...
    taskkill /im "%EXE_NAME%" /f >nul 2>nul
    for /l %%I in (1,1,20) do (
        tasklist /fi "imagename eq %EXE_NAME%" 2>nul | find /i "%EXE_NAME%" >nul
        if errorlevel 1 exit /b 0
        timeout /t 1 /nobreak >nul
    )
    set "FAIL_MESSAGE=Could not close %EXE_NAME%. Close it manually and run Build.bat again."
    exit /b 1
)
exit /b 0

:EnsureIcon
if exist "%ROOT%\icon.ico" exit /b 0
if exist "%ROOT%\icon.png" (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\tools\CreateIco.ps1" -InputPng "%ROOT%\icon.png" -OutputIco "%ROOT%\icon.ico"
    if errorlevel 1 (
        set "FAIL_MESSAGE=Could not create icon.ico."
        exit /b 1
    )
    exit /b 0
)
exit /b 0

:PrepareReleaseDir
if not exist "%RELEASE_DIR%" (
    mkdir "%RELEASE_DIR%" || (
        set "FAIL_MESSAGE=Could not create release folder."
        exit /b 1
    )
)

del /f /q "%RELEASE_DIR%\*" >nul 2>nul
for /d %%D in ("%RELEASE_DIR%\*") do rmdir /s /q "%%D" >nul 2>nul

for /f %%A in ('dir /b "%RELEASE_DIR%" 2^>nul ^| find /c /v ""') do set "RELEASE_LEFTOVERS=%%A"
if not "%RELEASE_LEFTOVERS%"=="0" (
    set "FAIL_MESSAGE=Could not clean %RELEASE_DIR%. Close ModHub.exe, File Explorer preview panes, or anything using that folder."
    exit /b 1
)

exit /b 0

:UpdateWebsiteCopy
if not exist "%WEBSITE_DIR%" (
    mkdir "%WEBSITE_DIR%" || (
        set "FAIL_MESSAGE=Could not create GithubWebsite folder."
        exit /b 1
    )
)

copy /y "%RELEASE_EXE%" "%WEBSITE_EXE%" >nul
if errorlevel 1 (
    set "FAIL_MESSAGE=Could not update GithubWebsite\%EXE_NAME%. Close anything using that file and run Build.bat again."
    exit /b 1
)

exit /b 0

:CleanPath
set "TARGET=%~1"
if "%TARGET%"=="" exit /b 0
if exist "%TARGET%" (
    rmdir /s /q "%TARGET%" >nul 2>nul
    if exist "%TARGET%" (
        set "FAIL_MESSAGE=Could not clean %TARGET%. Close any windows or apps using it."
        exit /b 1
    )
)
exit /b 0

:Fail
echo.
echo Build failed:
echo %FAIL_MESSAGE%
echo.
goto :EndWithError

:EndWithError
popd >nul
pause
exit /b 1

:End
popd >nul
pause
exit /b 0
