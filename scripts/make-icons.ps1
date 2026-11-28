$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$iconDir = Join-Path $PSScriptRoot '../extension/icons'
$source = [System.Drawing.Image]::FromFile((Join-Path $iconDir 'source-180.png'))
try {
    foreach ($size in 16, 32, 48, 128) {
        $icon = [System.Drawing.Bitmap]::new($size, $size)
        try {
            $graphics = [System.Drawing.Graphics]::FromImage($icon)
            try {
                $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.DrawImage($source, 0, 0, $size, $size)
            } finally {
                $graphics.Dispose()
            }
            $icon.Save((Join-Path $iconDir "icon-$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $icon.Dispose()
        }
    }
} finally {
    $source.Dispose()
}
