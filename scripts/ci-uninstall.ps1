# Étape 621 (Léo : « quand on désinstalle, ça doit obligatoirement tout désinstaller ») : les deux versions de Jaris,
# installées, lancées, remplies, mises à jour puis désinstallées sur un vrai Windows, à chaque construction (CI).
# - une MISE À JOUR ou une réinstallation par-dessus garde chaque fichier ;
# - une DÉSINSTALLATION ne laisse rien de Jaris, et ne touche à rien d'autre.
# Usage : pwsh scripts/ci-uninstall.ps1 -Setup <Jaris-Setup.exe> -Msix <Jaris-Store.msix non signé> [-Capture <image.png>]
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Msix, [string]$Capture)
$ErrorActionPreference = 'Stop'
# Il commence par vider les dossiers de Jaris et des modèles : jamais sur le PC de quelqu'un.
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Réservé aux machines jetables de la CI : ce script efface des dossiers de l''utilisateur.' }
$work = Join-Path $env:RUNNER_TEMP 'uninstall'
New-Item -ItemType Directory -Force $work | Out-Null
$Setup = (Get-Item $Setup).FullName
$Msix = (Get-Item $Msix).FullName
$hub = "$env:USERPROFILE\.cache\huggingface\hub"
$ours = 'models--istupakov--parakeet-tdt-0.6b-v3-onnx'
$family = 'Moulard.Jaris_5g9va5hqem6jc'
$package = "$env:LOCALAPPDATA\Packages\$family"
$errors = [Collections.Generic.List[string]]::new()

function Check([bool]$ok, [string]$what) {
  Write-Host ("  {0} {1}" -f $(if ($ok) { 'OK   ' } else { 'ÉCHEC' }), $what)
  if (-not $ok) { $errors.Add($what) }
}
# Une jonction morte existe encore : Test-Path dirait non.
function Present([string]$path) { $null -ne (Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue) }
function Put([string]$file, [string]$text = 'x') {
  New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
  Set-Content -LiteralPath $file -Value $text -Encoding utf8
}
function Link([string]$at, [string]$to) {
  New-Item -ItemType Directory -Force (Split-Path $at), $to | Out-Null
  cmd /c mklink /J "$at" "$to" | Out-Null
  if ($LASTEXITCODE) { throw "Jonction impossible : $at" }
}
function Wait-Until([scriptblock]$test, [int]$seconds, [string]$what) {
  $limit = (Get-Date).AddSeconds($seconds)
  while (-not (& $test)) {
    if ((Get-Date) -gt $limit) { Check $false "$what (pas fini en $seconds s)"; return }
    Start-Sleep -Milliseconds 500
  }
}
function Stop-Jaris { Get-Process Jaris -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2 }

# Un PC propre : les étapes d'avant de la CI ont lancé Jaris.
function Clear-Pc {
  Stop-Jaris
  foreach ($dir in "$env:APPDATA\Jaris", "$env:LOCALAPPDATA\Jaris", "$env:LOCALAPPDATA\jaris-updater", "$env:USERPROFILE\Jaris", "$env:USERPROFILE\.jaris", "$env:USERPROFILE\.ollama", "$env:USERPROFILE\.cache\huggingface", "$env:USERPROFILE\.cache\supertonic3") {
    if (Present $dir) { cmd /c rmdir /s /q "$dir" }
  }
  Get-ChildItem $env:TEMP -Filter 'jaris-*' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

# Les fichiers d'autres logiciels, à côté de ceux de Jaris.
$others = @("$hub\models--autre--logiciel\blobs\a", "$env:TEMP\autre-logiciel.tmp")
function Put-Others($files = $others) { $files | ForEach-Object { Put $_ 'aux autres' } }
function Check-Others($files = $others) { foreach ($file in $files) { Check ((Get-Content $file -ErrorAction SilentlyContinue) -eq 'aux autres') "gardé, à un autre logiciel : $file" } }

# Tout ce qui porte encore le nom de Jaris sur le PC.
function Check-Nothing([string[]]$places) {
  foreach ($place in $places) {
    Check (-not (Present $place)) "plus rien : $place"
    Get-ChildItem $place -Recurse -Force -ErrorAction SilentlyContinue | Select-Object -First 15 | ForEach-Object { Write-Host "        $($_.FullName)" }
  }
  foreach ($base in $env:APPDATA, $env:LOCALAPPDATA, $env:USERPROFILE, $env:TEMP, "$env:APPDATA\Microsoft\Windows\Start Menu\Programs", "$env:USERPROFILE\Desktop", "$env:LOCALAPPDATA\Packages") {
    Get-ChildItem $base -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'jaris' } | ForEach-Object { Check $false "reste : $($_.FullName)" }
  }
  Check (-not (Present "$hub\$ours")) 'le modèle de la voix'
  $run = Get-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue
  Check (-not ($run -and $run.GetValueNames() | Where-Object { [string]$run.GetValue($_) -match 'Jaris\.exe' })) 'plus rien au démarrage de Windows'
}

$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
function Installed { Get-ItemProperty $uninstallKey -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'Jaris*' } | Select-Object -First 1 }

function Install-Exe([string]$options) {
  # `/D=` doit être le dernier, sans guillemets (règle de NSIS).
  Start-Process $Setup -ArgumentList $options -Wait
  if (-not (Installed)) { throw "L'installeur n'a rien installé ($options)" }
}
function Uninstall-Exe {
  $command = (Installed).QuietUninstallString
  Write-Host "  $command"
  $exe, $options = [regex]::Match($command, '^"([^"]+)"\s*(.*)$').Groups[1, 2].Value
  # Le désinstalleur se recopie dans le dossier temporaire et rend la main tout de suite : attendre sa fin réelle.
  Start-Process $exe -ArgumentList $options -Wait
  Wait-Until { -not (Installed) } 120 'désinstallation'
  Wait-Until { -not (Get-Process | Where-Object { $_.Name -match '^(Un_|Au_|Jaris$)' }) } 60 'fin du désinstalleur'
  Start-Sleep -Seconds 1
}

# Un programme de Jaris encore ouvert (voix restée derrière) : ses fichiers sont verrouillés par Windows.
function Start-Leftover([string]$at) {
  New-Item -ItemType Directory -Force (Split-Path $at) | Out-Null
  Copy-Item "$env:SystemRoot\System32\PING.EXE" $at
  Start-Process $at -ArgumentList '-t', '127.0.0.1' -WindowStyle Hidden
}

function Launch-Exe([string]$dir) {
  $process = Start-Process "$dir\Jaris.exe" -PassThru
  Start-Sleep -Seconds 15
  Check ($null -ne (Get-Process -Id $process.Id -ErrorAction SilentlyContinue)) 'Jaris installé tourne encore après 15 s'
  Stop-Jaris
}

Write-Host '##### 1. Version .exe, à son emplacement habituel'
Clear-Pc
Install-Exe '/S /currentuser'
$program = Split-Path ([regex]::Match((Installed).UninstallString, '"([^"]+)"').Groups[1].Value)
Launch-Exe $program
Put-Others
$files = @(
  "$env:APPDATA\Jaris\conversations\essai.json", "$env:APPDATA\Jaris\generated-images\image.png",
  "$env:LOCALAPPDATA\Jaris\ollama-engine\versions\1.0.0\ollama.txt", "$env:LOCALAPPDATA\Jaris\image-generation\modele.gguf",
  "$env:USERPROFILE\.ollama\models\blobs\sha256-a", "$env:USERPROFILE\.ollama\id_ed25519", "$hub\$ours\blobs\a",
  "$env:USERPROFILE\.cache\supertonic3\onnx\a.onnx", "$env:TEMP\jaris-note-essai\note.txt"
)
$files | ForEach-Object { Put $_ 'à Jaris' }
if (-not (Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run')) { New-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' | Out-Null }
Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'electron.app.Jaris' -Value "`"$program\Jaris.exe`" --launched-at-login"
Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'Autre' -Value 'C:\Autre\autre.exe'
foreach ($options in '/S /currentuser --updated', '/S /currentuser') {
  Install-Exe $options
  $lost = @($files | Where-Object { -not (Test-Path $_) })
  Check ($lost.Count -eq 0) "mise à jour ($options) : rien de perdu $($lost -join ' ; ')"
}
if ($Capture) {
  # L'écran que voit l'utilisateur avant de confirmer.
  $exe = [regex]::Match((Installed).UninstallString, '"([^"]+)"').Groups[1].Value
  Start-Process $exe -ArgumentList '/currentuser'
  Start-Sleep -Seconds 6
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $area = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bitmap = [Drawing.Bitmap]::new($area.Width, $area.Height)
  [Drawing.Graphics]::FromImage($bitmap).CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
  $bitmap.Save($Capture)
  Get-Process | Where-Object { $_.Name -match '^(Un_|Au_|Uninstall)' } | Stop-Process -Force
  Start-Sleep -Seconds 1
  Check ($null -ne (Installed) -and (Test-Path $files[0])) 'désinstallation abandonnée au premier écran : rien n''est effacé'
}
Start-Leftover "$env:LOCALAPPDATA\Jaris\python-runtime\tools\python.exe"
Uninstall-Exe
Check-Nothing @($program, "$env:APPDATA\Jaris", "$env:LOCALAPPDATA\Jaris", "$env:LOCALAPPDATA\jaris-updater", "$env:USERPROFILE\.ollama", "$env:USERPROFILE\.cache\supertonic3")
Check-Others
Check ((Get-ItemPropertyValue 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'Autre') -eq 'C:\Autre\autre.exe') 'le démarrage d''un autre logiciel est gardé'
Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'Autre'

Write-Host '##### 2. Version .exe rangée sur un autre disque avec « Déplacer » (jonctions, programme dans le dossier de Jaris)'
Clear-Pc
$disk = if (Test-Path 'D:\') { 'D:' } else { $env:SystemDrive }
$root = "$disk\EssaiJaris"
Put "$env:APPDATA\Jaris\storage-location.json" (@{ root = $root } | ConvertTo-Json)
Install-Exe "/S /currentuser /D=$root\Jaris"
# Le cache Hugging Face est rangé lui aussi dans la racine au démarrage : le modèle d'un autre logiciel l'y garderait, exprès
# (test-uninstall-exe.mjs). Ici, rien ne la retient : elle doit disparaître.
Put-Others $others[1]
$bricks = @{
  "$env:USERPROFILE\.ollama\models" = 'ollama-models'
  "$env:LOCALAPPDATA\Jaris\python-runtime" = 'python-runtime'
  "$env:LOCALAPPDATA\Jaris\ollama-engine" = 'ollama-engine'
  "$env:LOCALAPPDATA\Jaris\image-generation" = 'image-generation'
  "$env:USERPROFILE\.cache\supertonic3" = 'supertonic-cache'
}
foreach ($link in $bricks.Keys) { Link $link "$root\$($bricks[$link])"; Put "$root\$($bricks[$link])\sous\fichier.bin" }
Put "$root\jaris-data\conversations\essai.json"
Launch-Exe "$root\Jaris"
Check (Test-Path "$root\electron") 'Jaris a bien lu son dossier sur ce disque'
[Environment]::SetEnvironmentVariable('OLLAMA_MODELS', "$root\ollama-models", 'User')
Start-Leftover "$root\python-runtime\tools\python.exe"
Uninstall-Exe
Check-Nothing (@($root, "$env:APPDATA\Jaris", "$env:LOCALAPPDATA\Jaris", "$env:USERPROFILE\.ollama") + $bricks.Keys)
Check-Others $others[1]
Check (-not [Environment]::GetEnvironmentVariable('OLLAMA_MODELS', 'User')) 'la variable OLLAMA_MODELS de Jaris'

Write-Host '##### 3. Version Microsoft Store'
Clear-Pc
Get-AppxPackage Moulard.Jaris | Remove-AppxPackage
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
# Deux versions du même paquet : la seconde vérifie qu'une MISE À JOUR garde tout.
Copy-Item $Msix "$work\v1.msix"; Sign "$work\v1.msix"
& "$bin\makeappx.exe" unpack /p $Msix /d "$work\un" /o | Out-Null
[xml]$xml = Get-Content "$work\un\AppxManifest.xml" -Raw
$old = [version]$xml.Package.Identity.Version
$xml.Package.Identity.Version = "$($old.Major).$($old.Minor + 1).0.0"
$xml.Save("$work\un\AppxManifest.xml")
& "$bin\makeappx.exe" pack /d "$work\un" /p "$work\v2.msix" /o | Out-Null
if ($LASTEXITCODE) { throw 'Paquet v2 impossible' }
Sign "$work\v2.msix"

# Ce que laissait une version d'avant l'étape 621 : tout dans %USERPROFILE%\Jaris, et des jonctions partout.
$former = "$env:USERPROFILE\Jaris"
Put "$former\jaris-data\profile.json" '{}'
Put "$former\jaris-data\conversations\essai.json" '{}'
$links = @{
  "$env:USERPROFILE\.ollama\models" = 'ollama-models'
  "$env:USERPROFILE\.jaris\python-runtime" = 'python-runtime'
  "$env:USERPROFILE\.jaris\ollama-engine" = 'ollama-engine'
  "$env:USERPROFILE\.cache\supertonic3" = 'supertonic-cache'
  "$env:USERPROFILE\.cache\huggingface" = 'huggingface-cache'
}
foreach ($link in $links.Keys) { Link $link "$former\$($links[$link])"; Put "$former\$($links[$link])\sous\fichier.bin" }
Put "$env:USERPROFILE\.jaris\image-generation\modele.gguf"
Put "$hub\$ours\blobs\a"
Put-Others

function Launch-Store {
  Start-Process "shell:AppsFolder\$family!Jaris"
  Start-Sleep -Seconds 25
  Check ($null -ne (Get-Process Jaris -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*WindowsApps*' })) 'la version Store tourne encore après 25 s'
  Stop-Jaris
}
$inside = "$package\LocalCache\Jaris"
$moved = @('jaris-data\profile.json', 'jaris-data\conversations\essai.json', 'image-generation\modele.gguf', "huggingface-cache\hub\$ours\blobs\a") + ($links.Values | ForEach-Object { "$_\sous\fichier.bin" })
Add-AppxPackage -Path "$work\v1.msix"
Launch-Store
foreach ($file in $moved) { Check (Test-Path "$inside\$file") "repris dans le dossier que Windows efface : $file" }
Check (-not (Present $former)) "l'ancien dossier est parti : $former"
foreach ($link in $links.Keys) { if ($link -notlike '*huggingface') { Check (-not (Present $link)) "la jonction est retirée : $link" } }
Check-Others

Add-AppxPackage -Path "$work\v2.msix"
Check ([version](Get-AppxPackage Moulard.Jaris).Version -gt $old) 'version Store mise à jour'
Launch-Store
foreach ($file in $moved) { Check (Test-Path "$inside\$file") "gardé après la mise à jour : $file" }

Get-AppxPackage Moulard.Jaris | Remove-AppxPackage
Wait-Until { -not (Present $package) } 60 'effacement du dossier du paquet par Windows'
Check-Nothing (@($package, $former, "$env:USERPROFILE\.jaris", "$env:USERPROFILE\.ollama", "$env:USERPROFILE\.cache\supertonic3"))
Check-Others
Clear-Pc

if ($errors.Count) { throw "$($errors.Count) défaut(s) :`n$($errors -join "`n")" }
Write-Host 'Désinstallation complète des deux versions, rien d''autre touché.'
