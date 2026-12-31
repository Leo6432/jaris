# Étape 621, essai 4 : le VRAI Jaris signé par le Store, déplacé par Windows sur un autre disque, puis désinstallé.
param([Parameter(Mandatory)][string]$ProductId)
$ErrorActionPreference = 'Stop'
$work = Join-Path $env:RUNNER_TEMP 'uninstall-probe'
New-Item -ItemType Directory -Force $work | Out-Null
$family = 'Moulard.Jaris_5g9va5hqem6jc'
$store = "$env:LOCALAPPDATA\Packages\$family"

function InPackage($name, $lines) {
  $done = "$work\$name.done"
  Remove-Item $done -ErrorAction SilentlyContinue
  Set-Content "$work\$name.cmd" -Encoding ascii -Value (@('@echo off') + $lines + @("echo fini> `"$done`""))
  Invoke-CommandInDesktopPackage -PackageFamilyName $family -AppId Jaris -Command 'cmd.exe' -Args "/c `"`"$work\$name.cmd`" > `"$work\$name.log`" 2>&1`"" -PreventBreakaway
  $limit = (Get-Date).AddMinutes(2)
  while (-not (Test-Path $done) -and (Get-Date) -lt $limit) { Start-Sleep -Seconds 1 }
  Get-Content "$work\$name.log" -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "    [$name] $_" }
  if (-not (Test-Path $done)) { throw "$name : pas fini en 2 minutes" }
}
function Lire($path) { try { "« $(Get-Content $path -Raw) » [$((Get-Item $path -Force).Attributes)]" } catch { "ERREUR $($_.Exception.Message)" } }

Write-Host '##### 1. Installation depuis le Store'
winget install --id $ProductId --source msstore --accept-source-agreements --accept-package-agreements --disable-interactivity 2>&1 | Select-Object -Last 6 | ForEach-Object { Write-Host "  $_" }
$package = Get-AppxPackage Moulard.Jaris
if (-not $package) { throw 'Jaris non installé depuis le Store' }
Write-Host "  $($package.PackageFullName) ; signature $($package.SignatureKind) ; $($package.InstallLocation)"

Write-Host '##### 2. Remplissage, puis « Déplacer » de Windows'
$dir = "$store\LocalCache\Jaris"
InPackage 'remplir' @("mkdir `"$dir\jaris-data`"", "mkdir `"$env:USERPROFILE\Pictures`"", "echo conversation> `"$dir\jaris-data\note.txt`"", "fsutil file createnew `"$dir\gros`" 300000000")
$vhd = "$env:RUNNER_TEMP\essai.vhdx"
Set-Content "$work\disque.txt" -Encoding ascii -Value @("create vdisk file=`"$vhd`" maximum=8000 type=expandable", "select vdisk file=`"$vhd`"", 'attach vdisk', 'create partition primary', 'format fs=ntfs quick label=essai', 'assign letter=V')
diskpart /s "$work\disque.txt" | Out-Null
Add-AppxVolume -Path 'V:' | Out-Null
$target = Get-AppxVolume | Where-Object { $_.PackageStorePath -like 'V:*' } | Select-Object -First 1
try { Move-AppxPackage -Package $package.PackageFullName -Volume $target; Write-Host '  DÉPLACÉ' } catch { Write-Host "  DÉPLACEMENT REFUSÉ : $($_.Exception.Message)" }
Write-Host "  programme : $((Get-AppxPackage Moulard.Jaris).InstallLocation)"
Write-Host "  LocalCache -> $((Get-Item "$store\LocalCache" -Force).Target)"
Write-Host "  note : $(Lire "$dir\jaris-data\note.txt")"

Write-Host '##### 3. Un ancien dossier du même disque rejoint celui du paquet'
if ((Get-Item "$store\LocalCache" -Force).Target) {
  New-Item -ItemType Directory -Force 'V:\Jaris\jaris-data' | Out-Null
  Set-Content 'V:\Jaris\jaris-data\ancien.txt' 'ancien dossier'
  Write-Host "  avant : $(Lire 'V:\Jaris\jaris-data\ancien.txt')"
  $js = @'
const fs = require('fs'), p = require('path')
const cache = p.join(process.env.LOCALAPPDATA, 'Packages', 'Moulard.Jaris_5g9va5hqem6jc', 'LocalCache')
const to = p.join(cache, 'Jaris2')
try { fs.renameSync('V:\\Jaris', to); console.log('renomme') } catch (e) { console.log(e.message) }
try { console.log('relu :', fs.readFileSync(p.join(to, 'jaris-data', 'ancien.txt'), 'utf8')) } catch (e) { console.log(e.message) }
try { fs.writeFileSync(p.join(to, 'jaris-data', 'neuf.txt'), 'neuf'); console.log('ecrit') } catch (e) { console.log(e.message) }
const note = p.join(cache, 'Jaris', 'jaris-data', 'note.txt')
const out = process.argv[2]
const essai = (nom, faire) => { try { console.log(nom, ':', faire()) } catch (e) { console.log(nom, ':', e.message) } }
essai('copyFile dehors', () => { fs.copyFileSync(note, p.join(out, 'copie.txt')); return fs.readFileSync(p.join(out, 'copie.txt'), 'utf8') })
essai('cp dehors', () => { fs.cpSync(note, p.join(out, 'cp.txt')); return fs.readFileSync(p.join(out, 'cp.txt'), 'utf8') })
essai('lu puis ecrit dehors', () => { fs.writeFileSync(p.join(out, 'ecrit.txt'), fs.readFileSync(note)); return fs.readFileSync(p.join(out, 'ecrit.txt'), 'utf8') })
fs.mkdirSync('V:\\Ancien\\sous', { recursive: true }); fs.writeFileSync('V:\\Ancien\\sous\\a.txt', 'venu de V')
essai('cp dedans', () => { fs.cpSync('V:\\Ancien', p.join(cache, 'Jaris', 'copie'), { recursive: true }); return fs.readFileSync(p.join(cache, 'Jaris', 'copie', 'sous', 'a.txt'), 'utf8') })
essai('lien dur', () => { fs.linkSync(note, p.join(cache, 'Jaris', 'lien.txt')); return fs.readFileSync(p.join(cache, 'Jaris', 'lien.txt'), 'utf8') })
essai('lien dur dehors', () => { fs.linkSync(note, 'V:\\lien-dehors.txt'); return fs.readFileSync('V:\\lien-dehors.txt', 'utf8') })
essai('renomme dehors', () => { fs.renameSync(p.join(cache, 'Jaris', 'lien.txt'), 'V:\\sorti.txt'); return fs.readFileSync('V:\\sorti.txt', 'utf8') })
'@
  Set-Content "$work\ranger.js" -Value $js -Encoding utf8
  InPackage 'ranger' @("`"$((Get-Command node).Source)`" `"$work\ranger.js`" `"$env:USERPROFILE\Pictures`"", "type `"$dir\jaris-data\note.txt`"")
  foreach ($f in 'copie', 'cp', 'ecrit') { Write-Host "  $f.txt vu par un autre programme : $(Lire "$env:USERPROFILE\Pictures\$f.txt")" }
  foreach ($f in 'V:\lien-dehors.txt', 'V:\sorti.txt') { Write-Host "  $f vu par un autre programme : $(Lire $f)" }
  Write-Host "  après, dehors : $(Lire "$store\LocalCache\Jaris2\jaris-data\ancien.txt")"
}

Write-Host '##### 4. Désinstallation'
Get-AppxPackage Moulard.Jaris | Remove-AppxPackage
Start-Sleep -Seconds 5
Write-Host "  dossier du paquet : existe=$(Test-Path $store)"
Write-Host "  fichiers restés sur V: : $(@(Get-ChildItem 'V:\' -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object FullName -notlike 'V:\System*').Count)"
foreach ($f in 'copie', 'cp', 'ecrit') { Write-Host "  $f.txt après désinstallation : $(Lire "$env:USERPROFILE\Pictures\$f.txt")" }
