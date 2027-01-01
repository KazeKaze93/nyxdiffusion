# no-room.ps1 BEFORE-setup.exe NEW-setup.exe: on a small disk of its own, for a runner (it makes a virtual disk, which takes
# the rights of an administrator). A new install without room leaves nothing; an update without room leaves the
# program of before as it was, without the mark of an install broken off; with room it goes through.
param([string]$Before, [string]$New)
$ErrorActionPreference = 'Stop'
$image = Join-Path ([IO.Path]::GetTempPath()) 'no-room.vhdx'
$script = Join-Path ([IO.Path]::GetTempPath()) 'no-room.txt'
@("create vdisk file=`"$image`" maximum=900 type=expandable", "select vdisk file=`"$image`"", 'attach vdisk', 'create partition primary',
  'format fs=ntfs quick label=noroom', 'assign letter=R') | Set-Content $script
diskpart /s $script | Out-Host
if (-not (Test-Path 'R:\')) { throw 'no small disk' }
$folder = 'R:\NyxDiffusion'
function Fill([int]$free) {
  Remove-Item 'R:\fill' -ErrorAction SilentlyContinue
  $size = [IO.DriveInfo]::new('R').AvailableFreeSpace - $free * 1MB
  fsutil file createnew R:\fill $size | Out-Null
  "free: $([int]([IO.DriveInfo]::new('R').AvailableFreeSpace / 1MB)) MB" | Out-Host
}
function Install([string]$setup) {
  $run = Start-Process $setup -ArgumentList '/S', "/D=$folder" -PassThru
  if (-not $run.WaitForExit(300000)) { $run.Kill(); throw 'a silent install hangs' }
  $run.ExitCode
}
function Whole { Get-ChildItem $folder -Recurse -File | ForEach-Object { "$($_.FullName) $($_.Length) $((Get-FileHash $_.FullName).Hash)" } }

Fill 100
$code = Install $New
if ($code -ne 2) { throw "a new install without room ended with $code" }
if (Test-Path $folder) { throw 'a new install without room left something' }

Remove-Item 'R:\fill'
$code = Install $Before
if ($code -ne 0) { throw "the version of before ended with $code" }
$was = Whole
Fill 50
$code = Install $New
if ($code -ne 2) { throw "an update without room ended with $code" }
if (Compare-Object $was (Whole)) { throw 'an update without room changed the program' }

Fill 300
$code = Install $New
if ($code -ne 0 -or (Test-Path "$folder\install-unfinished")) { throw "an update with room ended with $code" }
if ((Get-Item "$folder\nyxdiffusion.exe").Length -lt 1MB) { throw 'no program' }
'An install without room changes nothing; with room it goes through.'
