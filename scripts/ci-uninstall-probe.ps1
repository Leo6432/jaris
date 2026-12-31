# Étape 621 (Léo : « quand on désinstalle, ça doit obligatoirement tout désinstaller ») : ce que Windows efface vraiment à la
# désinstallation de la version Microsoft Store, mesuré sur un vrai Windows avant d'y ranger quoi que ce soit.
# Usage : pwsh scripts/ci-uninstall-probe.ps1 -Msix <paquet non signé>
param([Parameter(Mandatory)][string]$Msix)
$ErrorActionPreference = 'Stop'
$work = Join-Path $env:RUNNER_TEMP 'uninstall-probe'
New-Item -ItemType Directory -Force $work | Out-Null

$publisher = 'CN=32D80499-7B84-467E-9549-326C1D710140'
$cert = New-SelfSignedCertificate -Type Custom -Subject $publisher -KeyUsage DigitalSignature -FriendlyName 'Jaris CI (desinstallation)' -CertStoreLocation 'Cert:\CurrentUser\My' -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
$secret = ConvertTo-SecureString -String 'jaris-ci-test' -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath "$work\t.pfx" -Password $secret | Out-Null
Export-Certificate -Cert $cert -FilePath "$work\t.cer" | Out-Null
Import-Certificate -FilePath "$work\t.cer" -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople' | Out-Null
$bin = (Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" | Sort-Object FullName -Descending | Select-Object -First 1).DirectoryName

function Sign($path) {
  & "$bin\signtool.exe" sign /fd SHA256 /f "$work\t.pfx" /p jaris-ci-test $path | Out-Null
  if ($LASTEXITCODE) { throw "Signature impossible : $path" }
}
# Deux versions du même paquet : la seconde sert à vérifier qu'une MISE À JOUR garde tout.
Copy-Item $Msix "$work\v1.msix"; Sign "$work\v1.msix"
& "$bin\makeappx.exe" unpack /p $Msix /d "$work\un" /o | Out-Null
$manifest = "$work\un\AppxManifest.xml"
[xml]$xml = Get-Content $manifest -Raw
$old = [version]$xml.Package.Identity.Version
$xml.Package.Identity.Version = "$($old.Major).$($old.Minor + 1).0.0"
$xml.Save($manifest)
& "$bin\makeappx.exe" pack /d "$work\un" /p "$work\v2.msix" /o | Out-Null
if ($LASTEXITCODE) { throw 'Paquet v2 impossible' }
Sign "$work\v2.msix"

$family = 'Moulard.Jaris_5g9va5hqem6jc'
$store = "$env:LOCALAPPDATA\Packages\$family"
$python = (Get-Command python).Source
$dehors = "$env:SystemDrive\jaris-temoin"

function InPackage($name, $lines) {
  $done = "$work\$name.done"
  Remove-Item $done -ErrorAction SilentlyContinue
  Set-Content "$work\$name.cmd" -Encoding ascii -Value (@('@echo off') + $lines + @("echo fini> `"$done`""))
  Invoke-CommandInDesktopPackage -PackageFamilyName $family -AppId Jaris -Command 'cmd.exe' -Args "/c `"$work\$name.cmd`"" -PreventBreakaway
  $limit = (Get-Date).AddMinutes(4)
  while (-not (Test-Path $done) -and (Get-Date) -lt $limit) { Start-Sleep -Seconds 2 }
  if (-not (Test-Path $done)) { throw "$name : pas fini en 4 minutes" }
}

function Etat($titre) {
  Write-Host "=== $titre"
  foreach ($sub in 'LocalCache', 'LocalState') {
    $dir = "$store\$sub\Jaris"
    $files = @(Get-ChildItem $dir -Recurse -File -Force -ErrorAction SilentlyContinue)
    Write-Host ("  {0} : existe={1} ; {2} fichiers ; note={3}" -f $dir, (Test-Path $dir), $files.Count, (Get-Content "$dir\jaris-data\note.txt" -ErrorAction SilentlyContinue))
  }
  Write-Host "  dossier du paquet : existe=$(Test-Path $store) ; cible=$((Get-Item $store -Force -ErrorAction SilentlyContinue).Target)"
  Write-Host "  témoin hors du paquet : $(Get-Content "$dehors\temoin.txt" -ErrorAction SilentlyContinue)"
}

function Remplir {
  New-Item -ItemType Directory -Force $dehors | Out-Null
  Set-Content "$dehors\temoin.txt" 'intact'
  $lines = @()
  foreach ($sub in 'LocalCache', 'LocalState') {
    $dir = "$store\$sub\Jaris"
    $lines += @(
      "mkdir `"$dir\jaris-data`"", "mkdir `"$dir\ollama-models\blobs`"",
      "echo conversation> `"$dir\jaris-data\note.txt`"",
      "fsutil file createnew `"$dir\ollama-models\blobs\gros`" 300000000",
      "mklink /J `"$dir\lien-dehors`" `"$dehors`""
    )
  }
  # pip renomme ses fichiers : c'est ce qui échouait dans l'AppData redirigé (étape 500).
  $lines += @(
    "`"$python`" -m venv `"$store\LocalCache\Jaris\python-runtime`" > `"$work\pip.log`" 2>&1",
    "`"$store\LocalCache\Jaris\python-runtime\Scripts\python.exe`" -m pip install --no-cache-dir flatbuffers==25.12.19 numpy >> `"$work\pip.log`" 2>&1",
    "> `"$work\pip.code`" echo %ERRORLEVEL%"
  )
  InPackage 'remplir' $lines
  Write-Host "pip dans le dossier du paquet : code $(Get-Content "$work\pip.code")"
  Get-Content "$work\pip.log" | Select-Object -Last 3 | ForEach-Object { Write-Host "  $_" }
}

Remove-Item "$env:APPDATA\Jaris" -Recurse -Force -ErrorAction SilentlyContinue

Write-Host '##### 1. Installation, mise à jour, désinstallation (disque de Windows)'
Add-AppxPackage -Path "$work\v1.msix"
Remplir
Etat 'après remplissage (vu hors du paquet, comme par l''Explorateur)'
Add-AppxPackage -Path "$work\v2.msix"
Write-Host "Version installée : $((Get-AppxPackage Moulard.Jaris).Version)"
Etat 'après une MISE À JOUR'
Get-AppxPackage Moulard.Jaris | Remove-AppxPackage
Start-Sleep -Seconds 5
Etat 'après la DÉSINSTALLATION'

Write-Host '##### 2. Changement de disque fait par Windows, puis désinstallation'
Get-PSDrive -PSProvider FileSystem | ForEach-Object { Write-Host "  disque $($_.Root) libre $([math]::Round($_.Free / 1GB)) Go" }
try {
  Add-AppxPackage -Path "$work\v1.msix"
  Remplir
  # Un vrai disque NTFS à part (disque virtuel) : le D: des machines de GitHub refuse les paquets (0x800701C5).
  $vhd = "$env:RUNNER_TEMP\essai.vhdx"
  Set-Content "$work\disque.txt" -Encoding ascii -Value @("create vdisk file=`"$vhd`" maximum=8000 type=expandable", "select vdisk file=`"$vhd`"", 'attach vdisk', 'create partition primary', 'format fs=ntfs quick label=essai', 'assign letter=V')
  diskpart /s "$work\disque.txt" | Out-Null
  Write-Host "  V: $((Get-Volume -DriveLetter V).FileSystem) ; D: $((Get-Volume -DriveLetter D).FileSystem)"
  # 0x800701C5 = ERROR_CAPAUTHZ_NOT_AUTHORIZED : paquet signé par nous (pas par le Store) hors du disque de Windows.
  $unlock = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock'
  New-Item $unlock -Force | Out-Null
  Set-ItemProperty $unlock AllowAllTrustedApps 1 -Type DWord
  Set-ItemProperty $unlock AllowDevelopmentWithoutDevLicense 1 -Type DWord
  Add-AppxVolume -Path 'V:' | Out-Null
  Get-AppxVolume | ForEach-Object { Write-Host "  volume $($_.PackageStorePath) $($_.Name)" }
  $target = Get-AppxVolume | Where-Object { $_.PackageStorePath -like 'V:*' } | Select-Object -First 1
  try { Move-AppxPackage -Package (Get-AppxPackage Moulard.Jaris).PackageFullName -Volume $target }
  catch {
    Write-Host "  déplacement refusé : $(($_.Exception.Message -split "`n")[0..2] -join ' ')"
    # Autre chemin : installé directement sur ce disque (réglage de Windows « nouvelles applications »).
    Get-AppxPackage Moulard.Jaris | Remove-AppxPackage
    Add-AppxPackage -Path "$work\v1.msix" -Volume $target
    Remplir
  }
  Write-Host "Programme maintenant dans : $((Get-AppxPackage Moulard.Jaris).InstallLocation)"
  Etat 'après le changement de disque'
  Get-ChildItem 'V:\WpSystem' -Recurse -Depth 5 -Force -ErrorAction SilentlyContinue | Select-Object -First 12 | ForEach-Object { Write-Host "  $($_.FullName)" }
  Write-Host "  chiffrement (EFS) : note=$((Get-Item "$store\LocalCache\Jaris\jaris-data\note.txt" -Force -ErrorAction SilentlyContinue).Attributes) ; gros=$((Get-Item "$store\LocalCache\Jaris\ollama-models\blobs\gros" -Force -ErrorAction SilentlyContinue).Attributes) ; LocalCache=$((Get-Item "$store\LocalCache" -Force -ErrorAction SilentlyContinue).Attributes) -> $((Get-Item "$store\LocalCache" -Force -ErrorAction SilentlyContinue).Target)"
  icacls 'V:\WpSystem' | ForEach-Object { Write-Host "  $_" }
  New-Item -ItemType Directory -Force 'V:\Jaris\jaris-data' | Out-Null
  Set-Content 'V:\Jaris\jaris-data\ancien.txt' 'ancien dossier'
  Set-Content "$work\ranger.js" -Encoding utf8 -Value @(
    "const fs = require('fs'), p = require('path')",
    "const cache = p.join(process.env.LOCALAPPDATA, 'Packages', '$family', 'LocalCache')",
    "const real = fs.realpathSync.native(cache)",
    "let r = 'lien simple'; try { fs.renameSync('V:\\Jaris', p.join(cache, 'Jaris2')) } catch (e) { r = e.code }",
    "fs.writeFileSync('$($work.Replace('\','\\'))\\ranger.txt', JSON.stringify({ real, r, dev: [String(fs.statSync(cache, { bigint: true }).dev), String(fs.statSync('V:\\', { bigint: true }).dev), String(fs.statSync('C:\\', { bigint: true }).dev)] }))"
  )
  InPackage 'ranger' @("`"$((Get-Command node).Source)`" `"$work\ranger.js`" 2> `"$work\ranger.err`"")
  Write-Host "  renommage V:\Jaris vers le dossier du paquet : $(Get-Content "$work\ranger.txt" -ErrorAction SilentlyContinue) $(Get-Content "$work\ranger.err" -ErrorAction SilentlyContinue)"
  Write-Host "  relu : $(Get-Content "$store\LocalCache\Jaris2\jaris-data\ancien.txt" -ErrorAction SilentlyContinue)"
  Write-Host "  chiffrement après renommage : $((Get-Item "$store\LocalCache\Jaris2\jaris-data\ancien.txt" -Force -ErrorAction SilentlyContinue).Attributes)"
  InPackage 'ecrire' @("echo depuis V> `"$store\LocalCache\Jaris\jaris-data\apres.txt`"", "copy `"$store\LocalCache\Jaris\jaris-data\note.txt`" `"$work\relu.txt`"")
  Write-Host "  relu dans le paquet : $(Get-Content "$work\relu.txt" -ErrorAction SilentlyContinue)"
  Get-AppxPackage Moulard.Jaris | Remove-AppxPackage
  Start-Sleep -Seconds 5
  Etat 'après la DÉSINSTALLATION (disque V)'
  Get-ChildItem 'V:\WpSystem' -Recurse -File -Force -ErrorAction SilentlyContinue | Select-Object -First 10 | ForEach-Object { Write-Host "  reste $($_.FullName)" }
} catch {
  Write-Warning "Changement de disque : $($_.Exception.Message) (ligne $($_.InvocationInfo.ScriptLineNumber))"
  Get-AppxPackage Moulard.Jaris | Remove-AppxPackage -ErrorAction SilentlyContinue
}
