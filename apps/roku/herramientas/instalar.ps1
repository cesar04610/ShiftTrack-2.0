# Instala en la tele el .zip mas reciente y lo vuelve a instalar cada vez que cambia.
# La contrasena la escribe la persona aqui; solo vive en la memoria de esta ventana.
param([string]$Tele = '192.168.0.7', [string]$Zip = "$PSScriptRoot\..\salida\promociones.zip", [switch]$Vigilar, [securestring]$Clave)
$ErrorActionPreference = 'Stop'
$Zip = (Resolve-Path $Zip).Path
$folder = Split-Path $Zip
if (-not $Clave) { $Clave = Read-Host "Contrasena de rokudev en la tele $Tele" -AsSecureString }
$plain = (New-Object System.Net.NetworkCredential('', $Clave)).Password
$login = 'user = "rokudev:' + $plain.Replace('\', '\\').Replace('"', '\"') + '"'
$plain = $null

# curl recibe la contrasena por la entrada estandar: asi no aparece en la lista de procesos.
function Invoke-Tele([string[]]$Options) {
  $answer = $login | & "$env:SystemRoot\System32\curl.exe" -K - --digest -sS -m 120 -w '\nHTTP=%{http_code}' @Options
  $text = $answer -join "`n"
  if ($text -match 'HTTP=401\s*$') { Write-Host 'La tele no acepto la contrasena. Vuelve a intentarlo.' -ForegroundColor Red; exit 1 }
  $text
}
function Install-App {
  $text = Invoke-Tele @('-F', 'mysubmit=Install', '-F', "archive=@$Zip", "http://$Tele/plugin_install")
  $say = [regex]::Matches($text, '(Application Received[^<"\\]*|Identical to previous[^<"\\]*|Install Success[^<"\\]*|Install Failure[^<"\\]*|Compilation Failed[^<"\\]*|HTTP=\d+)') | ForEach-Object Value | Select-Object -Unique
  $line = "$(Get-Date -Format HH:mm:ss) $($say -join ' | ')"
  Write-Host $line
  Add-Content "$folder\instalacion.txt" $line
}
function Save-Screen {
  $null = Invoke-Tele @('-F', 'mysubmit=Screenshot', '-F', 'archive=', '-F', 'passwd=', "http://$Tele/plugin_inspect")
  $null = Invoke-Tele @('-o', "$folder\pantalla.jpg", "http://$Tele/pkgs/dev.jpg")
}
Install-App
if (-not $Vigilar) { exit 0 }
Write-Host 'Listo. Deja esta ventana abierta mientras se prueba; para terminar, cierrala.'
$seen = (Get-Item $Zip).LastWriteTimeUtc
while ($true) {
  Start-Sleep -Milliseconds 700
  try {
    if ((Get-Item $Zip).LastWriteTimeUtc -ne $seen) { Start-Sleep 1; $seen = (Get-Item $Zip).LastWriteTimeUtc; Install-App }
    # Para revisar la app: quien crea este archivo recibe una foto de la pantalla.
    if (Test-Path "$folder\foto.pedir") { Remove-Item "$folder\foto.pedir"; Save-Screen }
  } catch { Write-Host $_.Exception.Message -ForegroundColor Yellow }
}
