# Beryl OS build kit: builds beryl_OS.img.gz on Windows with Docker Desktop.
#   powershell -ExecutionPolicy Bypass -File .\build.ps1
# Steps: download GL.iNet's MT3000 firmware from GL.iNet's server (checksum-checked), unpack it, set up OpenWrt's
# ImageBuilder, build the image (scripts/20_graft_gl.sh), copy it here as beryl_OS.img.gz.
# Everything heavy runs in a Linux container. Its workspace is the Docker volume "beryl-work" (set BERYL_VOLUME to use
# another one). Running it again is safe: finished downloads are kept.

$ErrorActionPreference = 'Continue'   # Windows PowerShell 5.1 would stop on the build's normal stderr output
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with its progress bar
$here = $PSScriptRoot
$issues = 'https://github.com/try-except-pass/Beryl-OS/issues'
$volume = if ($env:BERYL_VOLUME) { $env:BERYL_VOLUME } else { 'beryl-work' }
# The build is made for this exact file: its patches must match GL.iNet's code byte for byte.
$glUrl = 'https://fw.gl-inet.com/firmware/mt3000-open/testing/mt3000-op-4.9.0-op24_beta1-1015-0528-1779955715.bin'
$glSha = '320902010e976ce82843b121569913c4b1b2727df3a6ffbd0b2390a828c1e750'

function Stop-Build([string]$message) {
    Write-Host ''
    Write-Host "BUILD STOPPED: $message" -ForegroundColor Red
    exit 1
}

function Test-Docker {
    docker info *> $null
    return ($LASTEXITCODE -eq 0)
}

# ---- 1. Docker ----
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Stop-Build 'Docker Desktop is not installed. Install it (winget install -e --id Docker.DockerDesktop), restart Windows, open Docker Desktop once, then run this again.'
}
if (-not (Test-Docker)) {
    Stop-Build "Docker isn't running. Open Docker Desktop, wait until it says it is running, then run this again."
}

# ---- 2. GL.iNet's firmware ----
$glDir = Join-Path $here 'gl-rom'
New-Item -ItemType Directory -Force $glDir | Out-Null
$glFile = Join-Path $glDir (Split-Path $glUrl -Leaf)
if (-not (Test-Path $glFile)) {
    Write-Host "== Downloading GL.iNet's firmware (76 MB) from $glUrl"
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $glUrl -OutFile "$glFile.part"
        Move-Item -Force "$glFile.part" $glFile
    } catch {
        Remove-Item -Force -ErrorAction SilentlyContinue "$glFile.part"
        Stop-Build "GL.iNet's firmware file could not be downloaded ($($_.Exception.Message)). GL.iNet may have removed it. Please open an issue at $issues and the image will be shared there."
    }
}
$sha = (Get-FileHash -Algorithm SHA256 $glFile).Hash.ToLower()
if ($sha -ne $glSha) {
    Remove-Item -Force $glFile
    Stop-Build "The downloaded GL.iNet firmware isn't the expected file (checksum $sha). GL.iNet may have changed it. Please open an issue at $issues and the image will be shared there."
}
Write-Host '== GL.iNet firmware: checksum OK'

# ---- 3. Builder container and workspace ----
Write-Host '== Preparing the build container (the first time takes a few minutes)'
docker build -q -t beryl-builder (Join-Path $here 'docker') | Out-Null
if ($LASTEXITCODE -ne 0) { Stop-Build 'Building the Docker container failed. Check your internet connection and run this again.' }
docker volume create $volume | Out-Null
foreach ($d in 'notes', 'out') { New-Item -ItemType Directory -Force (Join-Path $here $d) | Out-Null }

# One build step in the container. Docker Desktop sometimes drops a running container ("unexpected EOF"), so a failed
# step is tried once more.
function Invoke-Step([string]$title, [string]$script) {
    for ($try = 1; $try -le 2; $try++) {
        Write-Host "== $title"
        docker run --rm -v "${volume}:/work" -v "${here}:/project" beryl-builder bash "/project/scripts/$script"
        $code = $LASTEXITCODE
        if ($code -eq 0) { return }
        if (-not (Test-Docker)) {
            Stop-Build "Docker Desktop stopped during '$title'. Restart Docker Desktop and run this again (finished steps are kept)."
        }
        Write-Host "'$title' failed (exit code $code)." -ForegroundColor Yellow
    }
    Stop-Build "'$title' failed twice. Please open an issue at $issues with the last lines of the output above."
}

Invoke-Step "Unpacking GL.iNet's firmware" '01_inventory.sh'
Invoke-Step 'Setting up OpenWrt (downloads it the first time)' '10_build_base.sh'
Invoke-Step 'Building Beryl OS' '20_graft_gl.sh'

# ---- 4. Result ----
$img = Get-ChildItem (Join-Path $here 'out') -Filter '*-beryl-gl-*-squashfs-factory.img.gz' | Select-Object -First 1
if (-not $img -or $img.Length -lt 1MB) { Stop-Build "The build finished but left no image. Please open an issue at $issues." }
$result = Join-Path $here 'beryl_OS.img.gz'
Copy-Item -Force $img.FullName $result
Write-Host ''
Write-Host "Done: $result" -ForegroundColor Green
Write-Host "SHA-256: $((Get-FileHash -Algorithm SHA256 $result).Hash.ToLower())"
Write-Host 'Flash it to a microSD card with balenaEtcher or Raspberry Pi Imager (no need to unzip).'
