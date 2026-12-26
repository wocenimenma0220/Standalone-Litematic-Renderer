param(
    [Parameter(Mandatory=$true)][string]$Java,
    [Parameter(Mandatory=$true)][string]$Classes,
    [Parameter(Mandatory=$true)][string]$PipelineHome
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

# 将渲染管线自建的最小资源封装成同名版本 JAR，供 CLI 和桌面联动共用。
$fixture=Join-Path $PipelineHome 'fixture'
New-Item -ItemType Directory -Force -Path $fixture | Out-Null
$jar=Join-Path $fixture 'fixture.jar'
if(Test-Path -LiteralPath $jar){Remove-Item -LiteralPath $jar -Force}
$srcRoot = [IO.Path]::GetFullPath((Join-Path $PipelineHome 'assets/vanilla'))
$zip = [IO.Compression.ZipFile]::Open($jar, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($f in Get-ChildItem -LiteralPath $srcRoot -Recurse -File) {
        $rel = $f.FullName.Substring($srcRoot.Length + 1).Replace('\', '/')
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $rel) | Out-Null
    }
} finally {
    $zip.Dispose()
}

$schematic=Join-Path $PipelineHome 'pipeline.litematic'
$image=Join-Path $PipelineHome 'fixture-cli.png'
if(Test-Path -LiteralPath $image){Remove-Item -LiteralPath $image -Force}
& $Java '-Xmx1g' "-Dlitematicrender.home=$PipelineHome" "-Dlitematicrender.clientJar=$jar" '-Dlitematicrender.skins.offline=true' -cp $Classes io.github.litematicrender.Main --render $schematic $image 160 160
if($LASTEXITCODE -ne 0 -or -not(Test-Path -LiteralPath $image -PathType Leaf) -or (Get-Item -LiteralPath $image).Length -eq 0){
    throw '命令行使用测试客户端 JAR 渲染失败'
}
Write-Output '通过：命令行读取本地客户端 JAR 并渲染投影'
