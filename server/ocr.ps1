# Windows PowerShell 5.1. Binary stdin only; keep this script ASCII for legacy hosts.
param([Parameter(Mandatory)][ValidateSet('png','jpeg')][string]$Format)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$failure = 'UNAVAILABLE'
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $decoderType = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
    $bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
    $engineType = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
    $resultType = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
    $language = [Windows.Globalization.Language,Windows.Foundation,ContentType=WindowsRuntime]::new('zh-Hans-CN')
    $engine = $engineType::TryCreateFromLanguage($language)
    if (!$engine) { throw 'Language unavailable' }

    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    function Await-Result($operation, [Type]$type) {
        $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
        $task.GetAwaiter().GetResult()
    }

    $memory = [IO.MemoryStream]::new()
    [Console]::OpenStandardInput().CopyTo($memory)
    $memory.Position = 0
    $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
    $codec = if ($Format -eq 'png') { $decoderType::PngDecoderId } else { $decoderType::JpegDecoderId }
    $failure = 'INVALID_IMAGE'
    $decoder = Await-Result ($decoderType::CreateAsync($codec, $stream)) $decoderType
    $width = [int]$decoder.PixelWidth
    $height = [int]$decoder.PixelHeight
    $limit = [Math]::Min(8192, [int]$engineType::MaxImageDimension)
    if ($width -lt 1 -or $height -lt 1 -or $width -gt $limit -or $height -gt $limit -or
        ([long]$width * $height) -gt 16777216) {
        $failure = 'DIMENSIONS'
        throw 'Invalid dimensions'
    }
    # Decode only after checking the actual codec dimensions, in raw pixel coordinates.
    $bitmap = Await-Result ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) $bitmapType
    $failure = 'OCR_FAILED'
    $result = Await-Result ($engine.RecognizeAsync($bitmap)) $resultType
    $lines = @(foreach ($line in $result.Lines) {
        if (!$line.Words.Count) { continue }
        $x = $width; $y = $height; $right = 0; $bottom = 0
        foreach ($word in $line.Words) {
            $r = $word.BoundingRect
            $x = [Math]::Min([double]$x, $r.X)
            $y = [Math]::Min([double]$y, $r.Y)
            $right = [Math]::Max([double]$right, ($r.X + $r.Width))
            $bottom = [Math]::Max([double]$bottom, ($r.Y + $r.Height))
        }
        [ordered]@{ text = $line.Text; x = $x; y = $y; w = $right - $x; h = $bottom - $y }
    })
    [Console]::Write((ConvertTo-Json -Compress -Depth 4 -InputObject @{ lines = $lines; width = $width; height = $height }))
} catch {
    [Console]::Write($failure)
}
