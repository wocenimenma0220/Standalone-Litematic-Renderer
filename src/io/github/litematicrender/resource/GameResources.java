package io.github.litematicrender.resource;

import io.github.litematicrender.util.MiniJson;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.ZipFile;

/** 桌面端直接传客户端路径，独立命令行和验证脚本也可使用上次联动的实例。 */
public final class GameResources {
    private GameResources() {}

    public static Path clientJar(Path home) throws IOException {
        String override = System.getProperty("litematicrender.clientJar", "");
        if (!override.isBlank()) return Path.of(override).toAbsolutePath().normalize();
        var settings = json(home.resolve("settings/ui.json"));
        String linked = MiniJson.asString(settings.get("linkedMcDir"), "");
        if (!linked.isBlank()) {
            Path dir = Path.of(linked).toAbsolutePath().normalize();
            Path client = findClient(dir);
            if (client != null) return client;
            Path versions = dir.resolve("versions");
            if (Files.isDirectory(versions)) {
                try (var children = Files.list(versions)) {
                    for (Path version : children.filter(Files::isDirectory).toList()) {
                        Path candidate = findClient(version);
                        if (candidate == null) continue;
                        if (client != null) throw new IOException("检测到多个版本，请在 MC联动 中选择具体版本目录");
                        client = candidate;
                    }
                }
                if (client != null) return client;
            }
        }
        throw new IOException("请在 MC联动 中选择已安装的游戏实例，或指定 -Dlitematicrender.clientJar=客户端路径");
    }

    private static Path findClient(Path dir) throws IOException {
        if (!Files.isDirectory(dir)) return null;
        String name = dir.getFileName().toString();
        Path named = dir.resolve(name + ".jar");
        if (isClient(named)) return named;
        var manifest = json(dir.resolve(name + ".json"));
        for (String field : new String[]{"jar", "inheritsFrom"}) {
            String id = MiniJson.asString(manifest.get(field), "");
            if (!id.matches("[a-zA-Z0-9._+ -]+") || id.equals("..")) continue;
            Path parent = dir.resolveSibling(id).resolve(id + ".jar");
            if (isClient(parent)) return parent;
        }
        try (var files = Files.list(dir)) {
            return files.filter(p -> p.getFileName().toString().endsWith(".jar"))
                .sorted().filter(GameResources::isClient).findFirst().orElse(null);
        }
    }

    private static boolean isClient(Path file) {
        if (!Files.isRegularFile(file)) return false;
        try (var zip = new ZipFile(file.toFile())) {
            return zip.getEntry("assets/minecraft/blockstates/stone.json") != null;
        } catch (IOException ignored) { return false; }
    }

    private static Map<String,Object> json(Path path) {
        if (!Files.isRegularFile(path)) return Map.of();
        try { return MiniJson.parseObject(Files.readString(path)); }
        catch (IOException | RuntimeException ignored) { return Map.of(); }
    }

    /** 启动器将语言和字体等独立资源按内容存放在共享 assets/objects 目录。 */
    public static Map<String,Path> indexedFiles(Path jar) {
        if (!Files.isRegularFile(jar)) return Map.of();
        Path dir = jar.toAbsolutePath().getParent();
        String name = jar.getFileName().toString().replaceFirst("(?i)[.]jar$", "");
        var manifest = json(dir.resolve(name + ".json"));
        var index = MiniJson.asObject(manifest.get("assetIndex"));
        String id = index == null ? MiniJson.asString(manifest.get("assets"), "") : MiniJson.asString(index.get("id"), "");
        if (!id.matches("[a-zA-Z0-9._-]+")) return Map.of();
        for (int level = 0; level <= 2 && dir != null; level++, dir = dir.getParent()) {
            Path assets = dir.resolve("assets");
            var objects = MiniJson.asObject(json(assets.resolve("indexes").resolve(id + ".json")).get("objects"));
            if (objects == null) continue;
            var files = new LinkedHashMap<String,Path>();
            for (var entry : objects.entrySet()) {
                String key = entry.getKey();
                if (!key.equals("minecraft/lang/zh_cn.json") && !key.startsWith("minecraft/font/")) continue;
                var item = MiniJson.asObject(entry.getValue());
                if (item == null) continue;
                String hash = MiniJson.asString(item.get("hash"), "");
                if (!hash.matches("[0-9a-f]{40}")) continue;
                Path file = assets.resolve("objects").resolve(hash.substring(0, 2)).resolve(hash);
                if (Files.isRegularFile(file)) files.put("assets/" + key, file);
            }
            return files;
        }
        return Map.of();
    }
}
