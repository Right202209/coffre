const helpers = String.raw`
$ErrorActionPreference = 'Stop'
function Write-Line($line) { [Console]::Write([string]$line + [char]10) }
function Hex($value) {
  return [BitConverter]::ToString([Text.Encoding]::UTF8.GetBytes($value)).Replace('-', '').ToLowerInvariant()
}
function Fail($code) { Write-Line "ERROR $code "; Write-Line 'END'; exit 0 }
function Is-Absolute($path) { return $path -match '^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)' }
function Full-Path($value, $base) {
  $path = $value.Replace('/', '\')
  if ($path -eq '~') { $path = $env:USERPROFILE }
  elseif ($path.StartsWith('~\')) { $path = [IO.Path]::Combine($env:USERPROFILE, $path.Substring(2)) }
  if ($path -match '^\\\\(?:\?|\.)\\|^[A-Za-z]:[^\\]|^[A-Za-z]:$' -or $path -match '[<>"|?*]' -or !$path) { Fail 'invalid-path' }
  if (!(Is-Absolute $path)) {
    if ($path.StartsWith('\\')) { Fail 'invalid-path' }
    if ($path.StartsWith('\')) {
      $path = [IO.Path]::Combine([IO.Path]::GetPathRoot($base), $path.TrimStart('\'))
    } else { $path = [IO.Path]::Combine($base, $path) }
  }
  if ($path.Substring(2).Contains(':')) { Fail 'invalid-path' }
  foreach ($part in ($path -split '\\')) {
    if ($part -match '^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)') { Fail 'invalid-path' }
  }
  try { return [IO.Path]::GetFullPath($path) } catch { Fail 'invalid-path' }
}
function Wire-Path($path) {
  $root = [IO.Path]::GetPathRoot($path).TrimEnd('\')
  $path = $path.TrimEnd('\')
  if ($path -eq $root) { $path += '\' }
  return $path.Replace('\', '/')
}
function Is-Link($attributes) {
  return ($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0
}
function Check-Directory($directory) {
  try {
    $current = [IO.DirectoryInfo]::new($directory)
    $ancestors = [Collections.Generic.Stack[string]]::new()
    while ($null -ne $current) {
      $ancestors.Push($current.FullName)
      $current = $current.Parent
    }
    foreach ($ancestor in $ancestors) {
      $attributes = [IO.File]::GetAttributes($ancestor)
      if (Is-Link $attributes) { Fail 'windows-link' }
      if (!($attributes -band [IO.FileAttributes]::Directory)) { Fail 'cannot-open' }
    }
  } catch { Fail 'cannot-open' }
}
Write-Line 'HERDR_FILES_V1'
`;

export function windowsListScript(fileLimit) {
  return helpers + String.raw`
$directory = Full-Path $values[0] $env:USERPROFILE
Check-Directory $directory
$lines = [Collections.Generic.List[string]]::new()
$limited = 0
try {
  foreach ($path in [IO.Directory]::EnumerateFileSystemEntries($directory)) {
    if ($lines.Count -ge ${fileLimit}) { $limited = 1; break }
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($null -eq $item) { continue }
    $link = Is-Link $item.Attributes
    $folder = $item.PSIsContainer -and !$link
    $kind = if ($link) { 'l' } elseif ($folder) { 'd' } else { 'f' }
    $size = if ($folder -or $link) { '-' } else { $item.Length }
    $stamp = ([DateTimeOffset]::new($item.LastWriteTimeUtc)).ToUnixTimeSeconds()
    $hidden = [int](($item.Attributes -band [IO.FileAttributes]::Hidden) -ne 0)
    $lines.Add("ENTRY $kind $([int]$folder) $size $stamp $(Hex $item.Name) $hidden")
  }
} catch { Fail 'cannot-open' }
Write-Line ('PATH ' + (Hex (Wire-Path $directory)))
foreach ($line in $lines) { Write-Line $line }
Write-Line "LIMIT $limited"
Write-Line 'END'
`;
}

export const WINDOWS_ACTION_SCRIPT = helpers + String.raw`
function Exists($path) {
  try { $null = [IO.File]::GetAttributes($path); return $true }
  catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { return $false }
}
function Copy-Tree($from, $to, $stageName) {
  foreach ($child in [IO.Directory]::EnumerateFileSystemEntries($from)) {
    $name = [IO.Path]::GetFileName($child)
    if ($name -eq $stageName) { Fail 'inside-source' }
    $attributes = [IO.File]::GetAttributes($child)
    if (Is-Link $attributes) { Fail 'windows-link' }
    $target = [IO.Path]::Combine($to, $name)
    if ($attributes -band [IO.FileAttributes]::Directory) {
      $null = [IO.Directory]::CreateDirectory($target)
      Copy-Tree $child $target $stageName
    } else { [IO.File]::Copy($child, $target, $false) }
  }
}
$action = $values[0]
if ($action -ne 'cp' -and $action -ne 'mv') { Fail 'invalid-action' }
if (!(Is-Absolute ($values[1].Replace('/', '\'))) -or !(Is-Absolute ($values[3].Replace('/', '\')))) { Fail 'invalid-path' }
$base = Full-Path $values[3] $env:USERPROFILE
$source = (Full-Path $values[1] $base).TrimEnd('\')
if ($source -eq [IO.Path]::GetPathRoot($source + '\').TrimEnd('\')) { Fail 'invalid-path' }
Check-Directory ([IO.Path]::GetDirectoryName($source))
try {
  if (!(Exists $source)) { Fail 'source-missing' }
  $attributes = [IO.File]::GetAttributes($source)
  if (Is-Link $attributes) { Fail 'windows-link' }
  $folder = $attributes -band [IO.FileAttributes]::Directory
  $destination = Full-Path $values[2] $base
  if ([IO.Directory]::Exists($destination)) {
    Check-Directory $destination
    $destination = [IO.Path]::Combine($destination, [IO.Path]::GetFileName($source))
  }
  $destination = $destination.TrimEnd('\')
  $parent = [IO.Path]::GetDirectoryName($destination)
  Check-Directory $parent
  if ($folder) {
    # Resolve aliases such as short (8.3) names before checking containment.
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class HerdrDirectory {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern SafeFileHandle CreateFile(string path, uint access,
    uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,
    StringBuilder path, uint size, uint flags);
  public static string Resolve(string path) {
    using (var handle = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
      if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
      var result = new StringBuilder(32768);
      uint length = GetFinalPathNameByHandle(handle, result, (uint)result.Capacity, 0);
      if (length == 0 || length >= result.Capacity) throw new Win32Exception(Marshal.GetLastWin32Error());
      return result.ToString().TrimEnd('\\');
    }
  }
}
'@
    $realSource = [HerdrDirectory]::Resolve($source)
    $realParent = [HerdrDirectory]::Resolve($parent)
    if ($realParent.Equals($realSource, [StringComparison]::OrdinalIgnoreCase) -or
        $realParent.StartsWith($realSource + '\', [StringComparison]::OrdinalIgnoreCase)) { Fail 'inside-source' }
  }
  if (Exists $destination) { Fail 'destination-exists' }
  if ($action -eq 'mv') {
    if ($folder) {
      if ([IO.Path]::GetPathRoot($source) -ne [IO.Path]::GetPathRoot($destination)) { Fail 'windows-directory-volume' }
      [IO.Directory]::Move($source, $destination)
    }
    else { [IO.File]::Move($source, $destination) }
  } elseif ($folder) {
    $stageName = '.herdr-copy-' + [Guid]::NewGuid().ToString('N')
    $stage = [IO.Path]::Combine($parent, $stageName)
    $null = [IO.Directory]::CreateDirectory($stage)
    try {
      Copy-Tree $source $stage $stageName
      [IO.Directory]::Move($stage, $destination)
    } finally {
      if ([IO.Directory]::Exists($stage)) { [IO.Directory]::Delete($stage, $true) }
    }
  } else { [IO.File]::Copy($source, $destination, $false) }
} catch {
  $failure = $_.Exception
  while ($null -ne $failure) {
    if (($failure.HResult -band 0xffff) -in 80, 183) { Fail 'destination-exists' }
    $failure = $failure.InnerException
  }
  Fail 'command-failed'
}
Write-Line ('DONE ' + (Hex (Wire-Path $destination)))
Write-Line 'END'
`;
