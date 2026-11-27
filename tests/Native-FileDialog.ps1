param(
    [Parameter(Mandatory)][int]$OwnerId,
    [string]$Title,
    [string]$Path,
    [string]$ExpectedName,
    [string]$ButtonText,
    [string]$ExplorerDirectory,
    [switch]$Cancel,
    [switch]$Accept,
    [switch]$Observe,
    [switch]$Close
)
$ErrorActionPreference = 'Stop'
if ($ExplorerDirectory) {
    $expected = [IO.Path]::GetFullPath($ExplorerDirectory).TrimEnd('\')
    $shell = New-Object -ComObject Shell.Application
    $deadline = [datetime]::UtcNow.AddSeconds(12)
    do {
        foreach ($window in $shell.Windows()) {
            if ([IO.Path]::GetFileName($window.FullName) -ne 'explorer.exe') { continue }
            $location = [string]$window.Document.Folder.Self.Path
            if ($location.TrimEnd('\') -ieq $expected) { exit 0 }
        }
        Start-Sleep -Milliseconds 250
    } while ([datetime]::UtcNow -lt $deadline)
    throw 'Explorer did not open the verified output directory.'
}
if ($Close) {
    if (-not (Get-Process -Id $OwnerId).CloseMainWindow()) { throw 'AudioBox main window could not be closed.' }
    exit 0
}

Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class AudioBoxDialogTest
{
    private delegate bool EnumProc(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr window, EnumProc callback, IntPtr parameter);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr value, StringBuilder text);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr value, string text);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr value, IntPtr data);

    public static IntPtr Find(uint owner, string title)
    {
        IntPtr result = IntPtr.Zero;
        EnumWindows((window, unused) => {
            uint process;
            GetWindowThreadProcessId(window, out process);
            if (process != owner || !IsWindowVisible(window)) return true;
            var text = new StringBuilder(256);
            GetWindowText(window, text, text.Capacity);
            if (text.ToString() != title) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }

    public static IntPtr[] Children(IntPtr dialog)
    {
        var children = new List<IntPtr>();
        EnumChildWindows(dialog, (window, unused) => { children.Add(window); return true; }, IntPtr.Zero);
        return children.ToArray();
    }

    public static string ClassName(IntPtr window)
    {
        var text = new StringBuilder(256);
        GetClassName(window, text, text.Capacity);
        return text.ToString();
    }

    public static string ReadText(IntPtr window)
    {
        var text = new StringBuilder(1024);
        SendMessage(window, 0x000D, new IntPtr(text.Capacity), text);
        return text.ToString();
    }

    public static bool EnterPath(IntPtr window, string path)
    {
        return SendMessage(window, 0x000C, IntPtr.Zero, path) != IntPtr.Zero;
    }
}
'@

$window = [IntPtr]::Zero
$button = $null
$field = $null
$children = @()
$id = if ($Cancel) { 2 } else { 1 }
$needsField = -not $Cancel -and (-not $Accept -or $ExpectedName)
$deadline = [datetime]::UtcNow.AddSeconds(15)
do {
    $window = [AudioBoxDialogTest]::Find([uint32]$OwnerId, $Title)
    if ($window -ne [IntPtr]::Zero) {
        $children = @([AudioBoxDialogTest]::Children($window) | Where-Object { [AudioBoxDialogTest]::IsWindowVisible($_) })
        $button = $children | Where-Object {
            [AudioBoxDialogTest]::ClassName($_) -eq 'Button' -and
            [AudioBoxDialogTest]::IsWindowEnabled($_) -and
            $(if ($ButtonText) {
                [AudioBoxDialogTest]::ReadText($_).Replace('&','').Trim() -eq $ButtonText
            } else {
                [AudioBoxDialogTest]::GetDlgCtrlID($_) -eq $id
            })
        } | Select-Object -First 1
        if ($needsField) {
            $field = $children | Where-Object {
                $parent = [AudioBoxDialogTest]::GetParent($_)
                $group = [AudioBoxDialogTest]::GetParent($parent)
                $fieldId = [AudioBoxDialogTest]::GetDlgCtrlID($_)
                [AudioBoxDialogTest]::ClassName($_) -eq 'Edit' -and
                ($fieldId -eq 1152 -or [AudioBoxDialogTest]::GetDlgCtrlID($group) -eq 1148 -or
                [AudioBoxDialogTest]::GetDlgCtrlID($parent) -eq 1148 -or
                ($fieldId -eq 1001 -and [AudioBoxDialogTest]::ClassName($parent) -eq 'ComboBox'))
            } | Select-Object -First 1
        }
        if ($button -and (-not $needsField -or $field)) { break }
    }
    Start-Sleep -Milliseconds 150
} while ([datetime]::UtcNow -lt $deadline)
if ($window -eq [IntPtr]::Zero) { throw "The native dialog did not open for $Title." }

if (-not $button) {
    $children | Where-Object { [AudioBoxDialogTest]::ClassName($_) -eq 'Button' } |
        ForEach-Object { Write-Host "$([AudioBoxDialogTest]::GetDlgCtrlID($_)) $([AudioBoxDialogTest]::ReadText($_))" }
    throw "Native action button $id $ButtonText was unavailable in $Title."
}
if ($Observe) { exit 0 }
if ($needsField) {
    if (-not $field) {
        $children | ForEach-Object { Write-Host "$([AudioBoxDialogTest]::GetDlgCtrlID($_)) $([AudioBoxDialogTest]::ClassName($_))" }
        throw "The editable filename field was unavailable in $Title."
    }
    if ($ExpectedName) {
        $actual = [AudioBoxDialogTest]::ReadText($field).Trim('"')
        if ($actual -cne $ExpectedName -and $actual -cne [IO.Path]::GetFileNameWithoutExtension($ExpectedName)) {
            throw "Unexpected default filename for $Title. Actual value: $actual"
        }
    }
    if (-not $Accept -and -not [AudioBoxDialogTest]::EnterPath($field, $Path)) { throw 'Could not enter the path into the native dialog.' }
}
if (-not [AudioBoxDialogTest]::PostMessage($button, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) {
    throw "Could not activate the native dialog button $id."
}
