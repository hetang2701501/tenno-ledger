<#
  Read-only memory access entry point, invoked by collector/mem-read.mjs.
  Zero npm dependencies.

  Usage:
    powershell -NoProfile -File readmem.ps1 -Mode find  -ProcessName Warframe.x64
    powershell -NoProfile -File readmem.ps1 -Mode probe -ProcessId 1234
    powershell -NoProfile -File readmem.ps1 -Mode read  -ProcessId 1234 -Address 4096 -Size 64
    powershell -NoProfile -File readmem.ps1 -Mode scan  -ProcessId 1234 -PatternHex "90AB"

  The handle is opened with read + limited-query access bits only. Every entry point
  that could modify the target process is absent from this script and from
  ReadOnlyMemory.cs (collector/selfcheck.mjs verifies this file by file).

  NOTE: this file is intentionally ASCII-only so that Windows PowerShell 5.1 parses it
  correctly without a BOM.
#>

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('find', 'probe', 'read', 'scan')]
  [string]$Mode,

  [int]$ProcessId = 0,
  [string]$ProcessName = '',

  [long]$Address = 0,
  [int]$Size = 0,

  [string]$PatternHex = '',
  [long]$Start = 0,
  [long]$End = 0,
  [int]$MaxMatches = 8,
  [int]$ChunkSize = 1048576,
  [long]$MaxBytes = 2147483648
)

$ErrorActionPreference = 'Stop'

function Emit($obj) {
  $obj | ConvertTo-Json -Depth 6 -Compress
}

if (-not [Environment]::Is64BitProcess) {
  Emit @{ ok = $false; code = 'NOT_64BIT'; message = '64-bit PowerShell required' }
  exit 1
}

if ($Mode -eq 'find') {
  if ([string]::IsNullOrWhiteSpace($ProcessName)) {
    Emit @{ ok = $false; code = 'BAD_ARGS'; message = 'find requires -ProcessName' }
    exit 1
  }
  $procs = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
    Select-Object Id, ProcessName)
  Emit @{ ok = $true; mode = 'find'; processes = $procs }
  exit 0
}

if ($ProcessId -le 0) {
  Emit @{ ok = $false; code = 'BAD_ARGS'; message = '-ProcessId required' }
  exit 1
}

$csPath = Join-Path $PSScriptRoot 'ReadOnlyMemory.cs'
if (-not (Test-Path $csPath)) {
  Emit @{ ok = $false; code = 'NATIVE_MISSING'; message = 'ReadOnlyMemory.cs not found' }
  exit 1
}

try {
  Add-Type -Path $csPath -ErrorAction Stop
}
catch {
  Emit @{ ok = $false; code = 'NATIVE_COMPILE_FAILED'; message = $_.Exception.Message }
  exit 1
}

$handle = [IntPtr]::Zero
try {
  $handle = [TennoLedger.Collector.ReadOnlyMemory]::Open($ProcessId)
  if ($handle -eq [IntPtr]::Zero) {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    Emit @{ ok = $false; code = 'OPEN_FAILED'; win32Error = $err; message = 'cannot open process (admin rights or exited process)' }
    exit 1
  }

  $requested = [TennoLedger.Collector.Native]::READ_ONLY_ACCESS
  $granted = [TennoLedger.Collector.ReadOnlyMemory]::GrantedAccess($handle)

  # Write / control access bits. Used only to assert that none of them was granted.
  $forbiddenBits = 0x0001 -bor 0x0002 -bor 0x0008 -bor 0x0020 -bor 0x0040 -bor 0x0200 -bor 0x0800 -bor 0x10000000
  $writeBitsPresent = (($granted -band $forbiddenBits) -ne 0)

  $base = [ordered]@{
    ok               = $true
    mode             = $Mode
    pid              = $ProcessId
    requestedAccess  = $requested
    grantedAccess    = $granted
    writeBitsPresent = $writeBitsPresent
  }

  if ($writeBitsPresent) {
    $base.ok = $false
    $base.code = 'UNEXPECTED_ACCESS'
    $base.message = 'handle was granted write/control access bits; refusing to continue'
    Emit $base
    exit 1
  }

  switch ($Mode) {
    'probe' {
      $base['handleOpened'] = $true
      # Prove the read path works: read the first 2 bytes of the main module image.
      $moduleInfo = $null
      try {
        $proc = Get-Process -Id $ProcessId -ErrorAction Stop
        $mm = $proc.MainModule
        if ($null -ne $mm) {
          $moduleInfo = [ordered]@{
            name = $mm.ModuleName
            base = $mm.BaseAddress.ToInt64()
            size = $mm.ModuleMemorySize
          }
        }
      }
      catch {
        $moduleInfo = $null
      }
      $base['module'] = $moduleInfo
      if ($null -ne $moduleInfo) {
        $head = [TennoLedger.Collector.ReadOnlyMemory]::Read($handle, $moduleInfo.base, 2)
        if ($null -ne $head) {
          $base['readProbe'] = [System.BitConverter]::ToString($head).Replace('-', '')
          $base['readApiAvailable'] = $true
        }
        else {
          $base['readApiAvailable'] = $false
        }
      }
      Emit $base
      exit 0
    }
    'read' {
      if ($Size -le 0) {
        $base.ok = $false
        $base.code = 'BAD_ARGS'
        $base.message = 'read requires -Size > 0'
        Emit $base
        exit 1
      }
      $bytes = [TennoLedger.Collector.ReadOnlyMemory]::Read($handle, $Address, $Size)
      if ($null -eq $bytes) {
        $base.ok = $false
        $base.code = 'READ_FAILED'
        Emit $base
        exit 1
      }
      $base['address'] = $Address
      $base['size'] = $bytes.Length
      $base['hex'] = [System.BitConverter]::ToString($bytes).Replace('-', '')
      Emit $base
      exit 0
    }
    'scan' {
      if ([string]::IsNullOrWhiteSpace($PatternHex)) {
        $base.ok = $false
        $base.code = 'BAD_ARGS'
        $base.message = 'scan requires -PatternHex'
        Emit $base
        exit 1
      }
      $clean = ($PatternHex -replace '[^0-9A-Fa-f]', '')
      if ($clean.Length -lt 2 -or ($clean.Length % 2) -ne 0) {
        $base.ok = $false
        $base.code = 'BAD_ARGS'
        $base.message = 'PatternHex must be an even number of hex characters'
        Emit $base
        exit 1
      }
      $pattern = [byte[]]::new($clean.Length / 2)
      for ($i = 0; $i -lt $pattern.Length; $i++) {
        $pattern[$i] = [System.Convert]::ToByte($clean.Substring($i * 2, 2), 16)
      }
      $res = [TennoLedger.Collector.ReadOnlyMemory]::Scan($handle, $pattern, $Start, $End, $MaxMatches, $ChunkSize, $MaxBytes)
      $base['matches'] = @($res.Matches)
      $base['bytesScanned'] = $res.BytesScanned
      $base['regionsScanned'] = $res.RegionsScanned
      $base['regionsSkipped'] = $res.RegionsSkipped
      $base['truncated'] = $res.Truncated
      Emit $base
      exit 0
    }
  }
}
finally {
  [TennoLedger.Collector.ReadOnlyMemory]::Close($handle)
}
