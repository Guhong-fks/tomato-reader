param(
  [string]$Label = 'snapshot',
  [string]$CsvPath = (Join-Path $PSScriptRoot '..\READER_BENCHMARK_RESULTS.csv'),
  [switch]$ReadEvents,
  [switch]$ClearEvents
)

$adb = Get-Command adb -ErrorAction Stop
$deviceList = & $adb.Source devices | Select-String '\sdevice$'
if ($deviceList.Count -ne 1) {
  throw "Connect exactly one Android device; found $($deviceList.Count)."
}

if ($ClearEvents) {
  & $adb.Source logcat -c
}

$device = (& $adb.Source shell getprop ro.product.model | Out-String).Trim()
$android = (& $adb.Source shell getprop ro.build.version.release | Out-String).Trim()
$api = (& $adb.Source shell getprop ro.build.version.sdk | Out-String).Trim()
$sizeLines = (& $adb.Source shell wm size | Out-String) -split '\r?\n'
$sizeLine = $sizeLines | Where-Object { $_ -match '^Override size:' } | Select-Object -First 1
if (-not $sizeLine) { $sizeLine = $sizeLines | Where-Object { $_ -match '^Physical size:' } | Select-Object -First 1 }
$resolution = $sizeLine -replace '^(Override|Physical) size:\s*', ''
$densityLines = (& $adb.Source shell wm density | Out-String) -split '\r?\n'
$densityLine = $densityLines | Where-Object { $_ -match '^Override density:' } | Select-Object -First 1
if (-not $densityLine) { $densityLine = $densityLines | Where-Object { $_ -match '^Physical density:' } | Select-Object -First 1 }
$density = $densityLine -replace '^(Override|Physical) density:\s*', ''
if ($resolution -notmatch '^\d+x\d+$') { throw "Unexpected display size output: $($sizeLines -join ' | ')" }
if ($density -notmatch '^\d+$') { throw "Unexpected display density output: $($densityLines -join ' | ')" }
$meminfo = (& $adb.Source shell dumpsys meminfo com.tomato.reader.mobile | Out-String)
$totalPss = $null
$nativePss = $null
$dalvikPss = $null
if ($meminfo -match '(?m)^\s*TOTAL PSS:\s*([0-9,]+)') { $totalPss = [int](($Matches[1] -replace ',', '')) }
if ($meminfo -match '(?m)^\s*Native Heap\s+([0-9,]+)') { $nativePss = [int](($Matches[1] -replace ',', '')) }
if ($meminfo -match '(?m)^\s*Dalvik Heap\s+([0-9,]+)') { $dalvikPss = [int](($Matches[1] -replace ',', '')) }

$record = [pscustomobject]@{
  capturedAt = (Get-Date).ToString('o')
  label = $Label
  device = $device
  android = $android
  api = $api
  resolution = $resolution
  densityDpi = $density
  totalPssKiB = $totalPss
  nativeHeapPssKiB = $nativePss
  dalvikHeapPssKiB = $dalvikPss
}
$parent = Split-Path -Parent $CsvPath
if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
if (Test-Path -LiteralPath $CsvPath) { $record | Export-Csv -LiteralPath $CsvPath -NoTypeInformation -Append -Encoding utf8 }
else { $record | Export-Csv -LiteralPath $CsvPath -NoTypeInformation -Encoding utf8 }
$record | Format-List

if ($ReadEvents) {
  $eventPath = [System.IO.Path]::ChangeExtension($CsvPath, '.events.log')
  $events = & $adb.Source logcat -d -v time | Select-String 'READER_BENCHMARK'
  $events | ForEach-Object { $_.Line } | Set-Content -LiteralPath $eventPath -Encoding utf8
  Write-Output "Reader events saved to $eventPath ($($events.Count) lines)."
}
