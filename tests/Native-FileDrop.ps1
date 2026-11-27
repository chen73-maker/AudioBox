#requires -Version 5.1
param(
    [Parameter(Mandatory)][int]$OwnerId,
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][int]$ClientX,
    [Parameter(Mandatory)][int]$ClientY
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Collections.Specialized;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class AudioBoxFileDrop {
    [StructLayout(LayoutKind.Sequential)]
    private struct PointData { public int X; public int Y; }
    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr hwnd, ref PointData point);
    [DllImport("user32.dll")]
    private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    private static extern bool SetPhysicalCursorPos(int x, int y);
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(PointData point);
    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")]
    private static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);

    public static bool Run(IntPtr hwnd, string file, int clientX, int clientY) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        var target = new PointData { X = clientX, Y = clientY };
        if (!ClientToScreen(hwnd, ref target)) return false;
        var workArea = Screen.FromPoint(new Point(target.X, target.Y)).WorkingArea;
        SetForegroundWindow(hwnd);
        var started = false;
        var atTarget = false;
        var outcome = DragDropEffects.None;
        using (var form = new Form()) {
            form.Text = "AudioBox drag test";
            form.StartPosition = FormStartPosition.Manual;
            form.Bounds = new Rectangle(target.X - 85, Math.Max(workArea.Top, target.Y - 150), 170, 84);
            form.TopMost = true;
            form.ShowInTaskbar = false;
            var source = new Button { Text = "MP4 test file", Dock = DockStyle.Fill };
            form.Controls.Add(source);
            source.MouseDown += (sender, args) => {
                var paths = new StringCollection { file };
                var files = new DataObject();
                files.SetFileDropList(paths);
                started = true;
                outcome = source.DoDragDrop(files, DragDropEffects.Copy);
                form.BeginInvoke((Action)form.Close);
            };
            form.Shown += (sender, args) => {
                var start = source.PointToScreen(new Point(source.Width / 2, source.Height / 2));
                var pointer = new Thread(() => {
                    Thread.Sleep(180);
                    SetPhysicalCursorPos(start.X, start.Y);
                    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
                    Thread.Sleep(180);
                    for (int step = 1; step <= 16; step++) {
                        SetPhysicalCursorPos(start.X + (target.X - start.X) * step / 16,
                                             start.Y + (target.Y - start.Y) * step / 16);
                        Thread.Sleep(30);
                    }
                    Thread.Sleep(140);
                    atTarget = GetAncestor(WindowFromPoint(target), 2) == hwnd;
                    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
                });
                pointer.IsBackground = true;
                pointer.Start();
            };
            using (var timer = new System.Windows.Forms.Timer { Interval = 7000 }) {
                timer.Tick += (sender, args) => form.Close();
                timer.Start();
                Application.Run(form);
            }
        }
        Console.WriteLine("Windows file drag started={0}, target={1}, effect={2}", started, atTarget, outcome);
        return started && atTarget;
    }
}
'@

$window = (Get-Process -Id $OwnerId).MainWindowHandle
if ($window -eq [IntPtr]::Zero) { throw 'AudioBox has no visible window for the drop test.' }
$file = (Resolve-Path -LiteralPath $Source).Path
if (-not [AudioBoxFileDrop]::Run($window, $file, $ClientX, $ClientY)) {
    throw 'The native file drag missed the AudioBox window.'
}
