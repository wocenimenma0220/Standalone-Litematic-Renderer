package io.github.litematicrender.serve;

import io.github.litematicrender.render.Image;
import io.github.litematicrender.render.RenderSettings;
import io.github.litematicrender.util.MiniJson;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/** 逐行 JSON-RPC：请求携带 id、method 和 params，回复保留相同 id，进度事件不占用请求编号。 */
public final class JsonRpcServer {
    private final RenderEngine engine;
    private final BufferedReader in;
    private final PrintStream out;
    private final AtomicLong seq = new AtomicLong();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "rpc-worker");
        t.setDaemon(true);
        return t;
    });
    private volatile Thread activeWorkerThread;
    private volatile boolean activeWorkerCancelable;
    private volatile boolean stopping;

    public JsonRpcServer(RenderEngine engine, BufferedReader in, PrintStream out) {
        this.engine = engine;
        this.in = in;
        this.out = out;
        this.engine.setEventSink(this::emit);
    }

    public static void main(String[] args) throws Exception {
        Path home = Path.of(System.getProperty("litematicrender.home", ".")).toAbsolutePath();
        RenderEngine engine = new RenderEngine(home);
        // 直接向标准输出文件描述符写 UTF-8，避免系统默认编码损坏中文文件名。


        PrintStream protocol = new PrintStream(
            new java.io.BufferedOutputStream(new java.io.FileOutputStream(java.io.FileDescriptor.out), 8192),
            false, StandardCharsets.UTF_8);
        // 标准输出仅用于协议，其他日志写入标准错误流。
        System.setOut(System.err);
        JsonRpcServer server = new JsonRpcServer(engine,
            new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)), protocol);
        server.run();
    }


    public void run() {
        emit(Map.of("event", "ready", "pid", ProcessHandle.current().pid(),
            "home", this.engine.home().toString(), "temporaryCaches", Map.of(
                "scenes", System.getProperty("litematicrender.cache.directory", this.engine.home().resolve("cache/scenes").toString()),
                "previews", this.engine.home().resolve("cache/previews").toString())));
        String line;
        try {
            while ((line = this.in.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty()) continue;
                if (!handle(line)) break;
            }
        } catch (Exception e) {
            log("server loop ended: " + e);
        } finally {
            this.stopping = true;
            this.engine.cancelPreview();
            this.engine.cancel();
            Thread w = this.activeWorkerThread;
            if (w != null) w.interrupt();
            this.worker.shutdownNow();
            try { this.worker.awaitTermination(3, TimeUnit.SECONDS); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
            this.engine.close();
        }
    }

    private static boolean isControlMethod(String method) {
        return switch (method) {
            case "ping", "cancel", "cancelPreview", "previewStatus", "previewLive", "previewResult", "skinSettings", "shutdown" -> true;
            default -> false;
        };
    }

    private static boolean isCancelableWorkerMethod(String method) {
        return switch (method) {
            case "render", "renderPreview", "renderAnimation", "writeAnimatedGif", "exportScene", "exportCachedScene", "exportSelectionScene" -> true;
            default -> false;
        };
    }

    private boolean handle(String line) {
        long id = -1;
        try {
            Map<String, Object> req = MiniJson.parseObject(line);
            Object idObj = req.get("id");
            if (idObj instanceof Number n) id = n.longValue();
            String method = MiniJson.asString(req.get("method"), "");
            Map<String, Object> params = MiniJson.asObject(req.get("params"));
            if (params == null) params = Map.of();

            if (isControlMethod(method)) {
                Map<String, Object> result = dispatch(method, params);
                if (result == SHUTDOWN) return false;
                reply(id, result);
                return true;
            }
            final long reqId = id;
            final Map<String, Object> reqParams = params;
            this.worker.execute(() -> {
                if (this.stopping) {
                    fail(reqId, new CancellationException("应用正在退出"));
                    return;
                }
                this.activeWorkerThread = Thread.currentThread();
                this.activeWorkerCancelable = isCancelableWorkerMethod(method);
                try {
                    Map<String, Object> result = dispatch(method, reqParams);
                    reply(reqId, result);
                } catch (Exception e) {
                    fail(reqId, e);
                } finally {
                    this.activeWorkerCancelable = false;
                    this.activeWorkerThread = null;
                    Thread.interrupted();
                }
            });
        } catch (Exception e) {
            fail(id, e);
        }
        return true;
    }

    private static final Map<String, Object> SHUTDOWN = Map.of("__shutdown", true);

    private Map<String, Object> dispatch(String method, Map<String, Object> p) throws Exception {
        switch (method) {
            case "ping":
                return Map.of("pong", true, "home", this.engine.home().toString());

            case "unloadResources":
                this.engine.unloadResources();
                return Map.of("unloaded", true);

            case "loadResources": {
                String root = MiniJson.asString(p.get("root"), null);
                String baseJar = MiniJson.asString(p.get("baseJar"), "");
                if (!baseJar.isBlank()) root = baseJar;
                Path path = root == null ? this.engine.defaultPackRoot() : Path.of(root);

                java.util.List<String> imports = new java.util.ArrayList<>();
                java.util.List<Object> arr = MiniJson.asArray(p.get("imports"));
                if (arr != null) {
                    for (Object o : arr) {
                        if (o instanceof String s) imports.add(s);
                    }
                }
                return this.engine.loadResources(path, imports);
            }

            case "open": {
                String file = require(p, "path");
                return this.engine.open(Path.of(file));
            }
            case "setVersionMapping":
                return this.engine.setVersionMapping(p);

            case "editPick": {var selection=MiniJson.asObject(p.get("selection"));return this.engine.editPick(vector(p,"origin"),vector(p,"direction"),MiniJson.asDouble(p.get("maximum"),4096),selection==null?null:vector(selection,"min"),selection==null?null:vector(selection,"max"));}
            case "editStates": return this.engine.editStates(MiniJson.asArray(p.get("positions")));
            case "commitEdits": return this.engine.commitEdits(MiniJson.asBool(p.get("rebasePreview"),false));
            case "editPatch": {var selection=MiniJson.asObject(p.get("selection"));return this.engine.editPatch(Path.of(require(p,"directory")),selection==null?null:vector(selection,"min"),selection==null?null:vector(selection,"max"));}
            case "inspectPosition": {var position=MiniJson.asArray(p.get("position"));if(position==null||position.size()!=3)throw new IllegalArgumentException("无效坐标");return this.engine.inspectPosition(position.stream().mapToInt(v->((Number)v).intValue()).toArray(),MiniJson.asBool(p.get("includeIcons"),true));}
            case "editBlock": return this.engine.editBlock(p);
            case "editRegion": return this.engine.editRegion(p);
            case "editShape": return this.engine.editShape(p);
            case "clipboardOp": return this.engine.clipboardOp(p);
            case "listPlacements": return this.engine.listPlacements();
            case "composeSchematics": return this.engine.composeSchematics(p);
            case "movePlacement": return this.engine.movePlacement(p);
            case "removePlacement": return this.engine.removePlacement(p);
            case "exportPlacementMeshes": return this.engine.exportPlacementMeshes(Path.of(require(p,"directory")),MiniJson.asArray(p.get("ids")));
            case "readRegion": {
                var bounds=MiniJson.asObject(p.get("selection"));
                double[] min=bounds!=null?vector(bounds,"min"):vector(p,"min");
                double[] max=bounds!=null?vector(bounds,"max"):vector(p,"max");
                return this.engine.readRegion(min,max,MiniJson.asInt(p.get("limit"),2048));
            }
            case "selectionStats": {
                var bounds=MiniJson.asObject(p.get("selection"));
                if(bounds==null)throw new IllegalArgumentException("请先设置选区范围");
                return this.engine.selectionStats(vector(bounds,"min"),vector(bounds,"max"),MiniJson.asString(p.get("query"),null));
            }
            case "writeAnimatedGif": {
                Path spool=Path.of(require(p,"spool"));
                Path out=Path.of(require(p,"out"));
                int width=MiniJson.asInt(p.get("width"),1024),height=MiniJson.asInt(p.get("height"),1024);
                int frames=MiniJson.asInt(p.get("frames"),RenderSettings.DEFAULT_ANIMATION_FRAMES);
                int delayCs=MiniJson.asInt(p.get("delay"),RenderSettings.DEFAULT_ANIMATION_DELAY_CS);
                return this.engine.writeAnimatedGif(spool,out,width,height,frames,delayCs,(stage,completed,total)->emit(Map.of("event","exportProgress","stage",stage,"completed",completed,"total",total)));
            }
            case "exportEdited": return this.engine.exportEdited(Path.of(require(p,"out")));
            case "searchBlocks": return this.engine.searchBlocks(require(p,"query"),MiniJson.asInt(p.get("offset"),0));
            case "writeBoard": return io.github.litematicrender.schematic.BoardSchematic.write(Path.of(require(p,"out")),MiniJson.asArray(p.get("cells")));
            case "materials": return this.engine.materials(MiniJson.asBool(p.get("waterAsIce"),false),MiniJson.asBool(p.get("includeIcons"),true));
            case "exportMaterials": return this.engine.exportMaterials(Path.of(require(p,"out")),MiniJson.asString(p.get("scope"),"combined"),MiniJson.asBool(p.get("waterAsIce"),false));
            case "skinSettings": return this.engine.skinSettings();
            case "pickBlock": return this.engine.pickBlock(vector(p,"origin"),vector(p,"direction"),MiniJson.asDouble(p.get("maximum"),4096));
            case "selectBlock": return this.engine.selectBlock(vector(p,"origin"),vector(p,"direction"),MiniJson.asDouble(p.get("maximum"),4096));
            case "setSkinOnline": return this.engine.setSkinOnline(MiniJson.asBool(p.get("online"),true));
            case "importSkin": return this.engine.importSkin(require(p,"identity"),Path.of(require(p,"path")));

            case "render": {
                RenderSettings s = settingsFrom(p);
                Path out = Path.of(require(p, "out"));
                boolean diag = MiniJson.asBool(p.get("diagnostics"), true);
                return this.engine.render(out, s, diag, (stage, completed, total) ->
                    emit(Map.of("event", "exportProgress", "stage", stage, "completed", completed, "total", total)));
            }

            case "renderPreview": {
                if(MiniJson.asBool(p.get("force"),false))this.engine.invalidateScene();


                RenderSettings s = settingsFrom(p);
                s.previewZoom = (float)Math.max(.05,Math.min(20,MiniJson.asDouble(p.get("previewZoom"),1)));
                Path tmp = java.nio.file.Files.createTempFile("litematic-preview", ".png");
                try {
                    Map<String, Object> r = this.engine.render(tmp, s, false);
                    byte[] bytes = java.nio.file.Files.readAllBytes(tmp);
                    Map<String, Object> out = new LinkedHashMap<>(r);
                    out.put("pngBase64", Base64.getEncoder().encodeToString(bytes));
                    return out;
                } finally {
                    java.nio.file.Files.deleteIfExists(tmp);
                }
            }

            case "renderAnimation": {
                RenderSettings s = settingsFrom(p);
                Path out = Path.of(require(p, "out"));
                int ticks = MiniJson.asInt(p.get("frames"), RenderSettings.DEFAULT_ANIMATION_FRAMES);
                int delayCs = MiniJson.asInt(p.get("delay"), RenderSettings.DEFAULT_ANIMATION_DELAY_CS);
                return this.engine.renderAnimation(out,s,ticks,delayCs,(stage,completed,total)->emit(Map.of("event","exportProgress","stage",stage,"completed",completed,"total",total)));
            }


            case "exportCachedScene": return this.engine.exportCachedStreamScene(MiniJson.asBool(p.get("force"),false),MiniJson.asBool(p.get("realLighting"),false),MiniJson.asBool(p.get("lightingEnabled"),true));
            case "exportSelectionScene": return this.engine.exportSelectionScene(Path.of(require(p,"atlas")),Path.of(require(p,"mesh")),settingsFrom(p));
            case "beginPreview": return this.engine.beginPreview(MiniJson.asBool(p.get("force"),false),MiniJson.asBool(p.get("realLighting"),false),MiniJson.asBool(p.get("lightingEnabled"),true));
            case "previewStatus": return this.engine.previewStatus(require(p,"id"),MiniJson.asInt(p.get("after"),-1),MiniJson.asObject(p.get("view")));
            case "previewLive": return this.engine.previewLive(require(p,"id"));
            case "previewResult": return this.engine.previewResult(require(p,"id"),MiniJson.asBool(p.get("overview"),false));
            case "cancelPreview": return this.engine.cancelPreview();
            case "sceneCacheStats": return this.engine.sceneCacheStats();
            case "configureSceneCache": return this.engine.configureSceneCache(MiniJson.asInt(p.get("limitMB"),4096),MiniJson.asBool(p.get("clear"),false));
            case "exportScene": {
                Path atlasOut = Path.of(require(p, "atlas"));
                Path meshOut = Path.of(require(p, "mesh"));
                if(MiniJson.asBool(p.get("streaming"),false))return this.engine.exportStreamScene(atlasOut,meshOut,MiniJson.asBool(p.get("force"),false),MiniJson.asBool(p.get("realLighting"),false),MiniJson.asBool(p.get("lightingEnabled"),true));
                String progressId=MiniJson.asString(p.get("progressId"),"");
                return this.engine.exportScene(atlasOut, meshOut, MiniJson.asBool(p.get("force"),false), MiniJson.asBool(p.get("realLighting"),false),MiniJson.asBool(p.get("lightingEnabled"),true),stage->{
                    if(!progressId.isEmpty())emit(Map.of("event","previewProgress","progressId",progressId,"stage",stage));
                });
            }

            case "cancel": {
                this.engine.cancel();
                Thread w = this.activeWorkerThread;
                if (w != null && this.activeWorkerCancelable) w.interrupt();
                return Map.of("cancelled", true);
            }
            case "releaseStreaming":
                this.engine.releaseStreaming();return Map.of("released",true);

            case "shutdown":
                this.stopping = true;
                this.engine.cancelPreview();
                this.engine.cancel();
                Thread w = this.activeWorkerThread;
                if (w != null && this.activeWorkerCancelable) w.interrupt();
                return SHUTDOWN;

            default:
                throw new IllegalArgumentException("unknown method: " + method);
        }
    }

    private static RenderSettings settingsFrom(Map<String, Object> p) throws java.io.IOException {
        RenderSettings s = new RenderSettings();
        s.rotationDeg = (float) MiniJson.asDouble(p.get("rotation"), s.rotationDeg);
        s.slantDeg = (float) MiniJson.asDouble(p.get("slant"), s.slantDeg);
        s.width = MiniJson.asInt(p.get("width"), s.width);
        s.height = MiniJson.asInt(p.get("height"), s.height);
        s.backgroundMode = MiniJson.asString(p.get("backgroundMode"), "color");
        s.transparentBackground = "checker".equals(s.backgroundMode)
            || MiniJson.asBool(p.get("transparent"), p.get("background") == null && s.transparentBackground);
        if (!s.transparentBackground && p.get("background") != null) {
            s.backgroundColor = MiniJson.asInt(p.get("background"), 0) | 0xFF000000;
        }
        s.checkerSize = Math.max(1, MiniJson.asInt(p.get("checkerSize"), 20));
        if (!s.transparentBackground && "image".equals(s.backgroundMode)) {
            Path image = Path.of(require(p, "backgroundImage"));
            if (java.nio.file.Files.size(image) > 10L*1024*1024) throw new java.io.IOException("背景图片不能超过 10 MB");
            s.backgroundImage = io.github.litematicrender.render.Image.read(image);
        }
        s.ambientShadeScale = (float) MiniJson.asDouble(p.get("ambientShadeScale"), s.ambientShadeScale);
        s.lightingEnabled = MiniJson.asBool(p.get("lightingEnabled"),true);
        var selection=MiniJson.asObject(p.get("selection"));
        if(selection!=null){s.selectionMin=vector(selection,"min");s.selectionMax=vector(selection,"max");for(int i=0;i<3;i++)if(!Double.isFinite(s.selectionMin[i])||!Double.isFinite(s.selectionMax[i])||Math.abs(s.selectionMin[i])>30000001||Math.abs(s.selectionMax[i])>30000001||s.selectionMin[i]>=s.selectionMax[i])throw new IllegalArgumentException("无效的渲染选择范围");}
        s.realLighting = MiniJson.asBool(p.get("realLighting"),false);
        s.animationTick = MiniJson.asInt(p.get("tick"), s.animationTick);
        s.interactiveMaxEdge = MiniJson.asInt(p.get("interactive"), s.interactiveMaxEdge);
        s.lossless = s.interactiveMaxEdge == 0 && MiniJson.asBool(p.get("lossless"), false);
        return s;
    }

    private static String require(Map<String, Object> p, String key) {
        String v = MiniJson.asString(p.get(key), null);
        if (v == null) throw new IllegalArgumentException("missing parameter: " + key);
        return v;
    }
    private static double[] vector(Map<String,Object> p,String key) {
        var list=MiniJson.asArray(p.get(key));
        if(list==null||list.size()!=3)throw new IllegalArgumentException("无效的点选参数："+key);
        double[] result=new double[3];
        for(int i=0;i<3;i++){if(!(list.get(i) instanceof Number number))throw new IllegalArgumentException("点选坐标必须为数字");result[i]=number.doubleValue();}
        return result;
    }

    // ------------------------------------------------------------------

    private void reply(long id, Map<String, Object> result) {
        Map<String, Object> msg = new LinkedHashMap<>();
        msg.put("id", id);
        msg.put("ok", true);
        msg.put("result", result);
        emit(msg);
    }

    private void fail(long id, Exception e) {
        Map<String, Object> msg = new LinkedHashMap<>();
        msg.put("id", id);
        msg.put("ok", false);
        msg.put("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        msg.put("errorType", e.getClass().getSimpleName());
        emit(msg);
    }

    private void log(String message) {
        emit(Map.of("event", "log", "message", message));
    }

    /** 同步写入一整行 JSON 并刷新，防止并发回复交错。 */
    private synchronized void emit(Map<String, Object> msg) {
        this.out.println(toJson(msg));
        this.out.flush();
    }

    // ------------------------------------------------------------------


    @SuppressWarnings("unchecked")
    static String toJson(Object o) {
        StringBuilder sb = new StringBuilder();
        write(sb, o);
        return sb.toString();
    }

    private static void write(StringBuilder sb, Object o) {
        if (o == null) { sb.append("null"); return; }
        if (o instanceof String s) { writeString(sb, s); return; }
        if (o instanceof Double d) { sb.append(Double.isFinite(d) ? d : "null"); return; }
        if (o instanceof Float f) { sb.append(Float.isFinite(f) ? f : "null"); return; }
        if (o instanceof Boolean || o instanceof Number) { sb.append(o); return; }
        if (o instanceof Map<?, ?> m) {
            sb.append('{');
            boolean first = true;
            for (Map.Entry<?, ?> e : m.entrySet()) {
                if (!first) sb.append(',');
                first = false;
                writeString(sb, String.valueOf(e.getKey()));
                sb.append(':');
                write(sb, e.getValue());
            }
            sb.append('}');
            return;
        }
        if (o instanceof Iterable<?> it) {
            sb.append('[');
            boolean first = true;
            for (Object v : it) {
                if (!first) sb.append(',');
                first = false;
                write(sb, v);
            }
            sb.append(']');
            return;
        }
        if (o instanceof Object[] arr) {
            sb.append('[');
            for (int i = 0; i < arr.length; i++) {
                if (i > 0) sb.append(',');
                write(sb, arr[i]);
            }
            sb.append(']');
            return;
        }
        writeString(sb, String.valueOf(o));
    }

    private static void writeString(StringBuilder sb, String s) {
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
                }
            }
        }
        sb.append('"');
    }


    public static String dataUrl(Image image) throws java.io.IOException {
        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
        javax.imageio.ImageIO.write(image.toBuffered(), "png", bos);
        return "data:image/png;base64," + Base64.getEncoder().encodeToString(bos.toByteArray());
    }
}
