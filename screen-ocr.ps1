$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class CaptureWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point position);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr GetTopWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr hwnd);
    [DllImport("user32.dll", EntryPoint="GetWindowLongW")] private static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out Rect value, int size);
    [DllImport("dwmapi.dll", EntryPoint="DwmGetWindowAttribute")]
    private static extern int DwmGetWindowIntAttribute(IntPtr hwnd, int attribute, out int value, int size);

    // The area the pointer can cover, as fractions of the region: left, top, right, bottom.
    // Null when the window is unavailable.
    public static double[] PointerInRegion(long handle, double x, double y, double width, double height) {
        IntPtr hwnd = new IntPtr(handle);
        Rect rect;
        Point cursor;
        if (IsIconic(hwnd) || DwmGetWindowAttribute(hwnd, 9, out rect, 16) != 0) return null;
        // An unknown position covers the whole region.
        if (!GetCursorPos(out cursor)) return new double[] { -1, -1, 2, 2 };
        double w = (rect.Right - rect.Left) * width;
        double h = (rect.Bottom - rect.Top) * height;
        double left = cursor.X - rect.Left - x * (rect.Right - rect.Left);
        double top = cursor.Y - rect.Top - y * (rect.Bottom - rect.Top);
        // The arrow and text pointers are drawn mostly below and right of the hotspot. Scale the
        // area with the display.
        double scale = Math.Max(96u, GetDpiForWindow(hwnd)) / 96.0;
        return new double[] { (left - 8 * scale) / w, (top - 12 * scale) / h, (left + 24 * scale) / w, (top + 32 * scale) / h };
    }

    public static object Find(int x, int y, uint assistantPid) {
        // Walk the visible top-level windows in z-order. Skip overlays and drag ghosts.
        for (IntPtr hwnd = GetTopWindow(IntPtr.Zero); hwnd != IntPtr.Zero; hwnd = GetWindow(hwnd, 2)) {
            if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) continue;
            uint owner;
            GetWindowThreadProcessId(hwnd, out owner);
            if (owner == assistantPid || GetWindowTextLength(hwnd) == 0) continue;
            int style = GetWindowLong(hwnd, -20);
            if ((style & (0x20 | 0x80 | 0x08000000)) != 0) continue;
            int cloaked;
            if (DwmGetWindowIntAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) continue;
            Rect rect;
            if (DwmGetWindowAttribute(hwnd, 9, out rect, 16) != 0) continue;
            if (x >= rect.Left && x < rect.Right && y >= rect.Top && y < rect.Bottom)
                return new { hwnd = hwnd.ToInt64().ToString(), x = rect.Left, y = rect.Top,
                    width = rect.Right - rect.Left, height = rect.Bottom - rect.Top };
        }
        return null;
    }
}
'@
$null = [CaptureWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-Result($operation, [Type] $resultType) {
    $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $task.GetAwaiter().GetResult()
}

# The app is English-only. Use an installed English recognizer and fall back to profile languages.
$engine = $null
$english = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages |
    Where-Object { $_.LanguageTag -like 'en*' } | Select-Object -First 1
if ($null -ne $english) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($english) }
if ($null -eq $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
# Lines in reading order, without the first line the pointer covers and the lines below it, which
# the pointer may hide or which would lose their speaker label.
function Read-ImageText([byte[]] $image, $pointers) {
    $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    $writer = [Windows.Storage.Streams.DataWriter]::new($stream)
    try {
        $writer.WriteBytes($image)
        $null = Wait-Result ($writer.StoreAsync()) ([uint32])
        $null = $writer.DetachStream()
        $stream.Seek(0)
        $decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Wait-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        try {
            $result = Wait-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
            $width = $bitmap.PixelWidth
            $height = $bitmap.PixelHeight
            $lines = foreach ($line in $result.Lines) {
                $boxes = $line.Words | ForEach-Object { $_.BoundingRect }
                [pscustomobject]@{
                    Text = $line.Text
                    Left = ($boxes | ForEach-Object { $_.X } | Measure-Object -Minimum).Minimum
                    Top = ($boxes | ForEach-Object { $_.Y } | Measure-Object -Minimum).Minimum
                    Right = ($boxes | ForEach-Object { $_.X + $_.Width } | Measure-Object -Maximum).Maximum
                    Bottom = ($boxes | ForEach-Object { $_.Y + $_.Height } | Measure-Object -Maximum).Maximum
                }
            }
            if (-not $lines) { return @{ text = ''; clipped = $false } }
            $cut = [double]::PositiveInfinity
            foreach ($pointer in $pointers) {
                foreach ($line in $lines) {
                    if ($line.Right -ge $pointer[0] * $width -and $line.Left -le $pointer[2] * $width -and
                        $line.Bottom -ge $pointer[1] * $height -and $line.Top -le $pointer[3] * $height) {
                        $cut = [Math]::Min($cut, $line.Top)
                    }
                }
            }
            $kept = @($lines | Where-Object { ($_.Top + $_.Bottom) / 2 -lt $cut })
            return @{ text = ($kept | ForEach-Object { $_.Text }) -join "`n"; clipped = $kept.Count -lt @($lines).Count }
        } finally { $bitmap.Dispose() }
    } finally {
        $writer.Dispose()
        $stream.Dispose()
    }
}

while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        $request = $line | ConvertFrom-Json
        if ($request.action -eq 'pick') {
            $response = @{ target = [CaptureWindow]::Find($request.x, $request.y, $request.pid) }
        } elseif ($request.action -eq 'cursor') {
            $response = @{ pointer = [CaptureWindow]::PointerInRegion([long]$request.hwnd,
                $request.x, $request.y, $request.width, $request.height) }
        } elseif ($null -eq $engine) {
            $response = @{ error = 'language' }
        } else {
            $response = Read-ImageText ([Convert]::FromBase64String($request.png)) $request.pointers
        }
    }
    catch { $response = @{ error = 'capture' } }
    [Console]::WriteLine(($response | ConvertTo-Json -Compress))
}
