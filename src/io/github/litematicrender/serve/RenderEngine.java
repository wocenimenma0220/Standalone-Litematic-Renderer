package io.github.litematicrender.serve;

import io.github.litematicrender.model.ModelBaker;
import io.github.litematicrender.render.Colormaps;
import io.github.litematicrender.render.GifWriter;
import io.github.litematicrender.render.Image;
import io.github.litematicrender.render.MeshExporter;
import io.github.litematicrender.render.RenderDiagnostics;
import io.github.litematicrender.render.RenderSettings;
import io.github.litematicrender.render.SchematicRenderer;
import io.github.litematicrender.render.SpriteAtlas;
import io.github.litematicrender.render.StreamMeshExporter;
import io.github.litematicrender.render.scene.ScenePicker;
import io.github.litematicrender.render.scene.SceneBuilder;
import io.github.litematicrender.render.scene.SceneMesh;
import io.github.litematicrender.resource.ResourceManager;
import io.github.litematicrender.schematic.LitematicaSchematic;
import io.github.litematicrender.world.BlockRegistry;
import io.github.litematicrender.world.Vec3i;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

/** 渲染引擎持有资源、图集、模型和投影状态，传输协议由 JsonRpcServer 单独负责。 */
public final class RenderEngine implements AutoCloseable {
    private final Path home;
    private final AtomicBoolean cancelled = new AtomicBoolean();

    private ResourceManager resources;
    private BlockRegistry registry;
    private Colormaps colormaps;
    private SpriteAtlas atlas;
    private ModelBaker baker;
    private Path loadedPackRoot;
    private List<Path> loadedUserPacks = List.of();
    private List<String> loadedUserPackNames = List.of();

    /** 场景生成与相机无关，旋转和缩放只需复用网格；文件或资源变化才使缓存失效。 */
    private SceneMesh scene;
    private SceneBuilder sceneBuilder;
    private SceneMesh selectedScene;
    private String selectedSceneKey;
    private SceneMesh pickedScene;
    private io.github.litematicrender.render.scene.ScenePicker picker;
    private BlockInspector inspector;
    private String sceneKey;
    private SceneBuilder streamBuilder;
    private final Map<io.github.litematicrender.render.scene.SectionVisibility.Position,io.github.litematicrender.render.scene.ScenePicker> streamPickCache=new java.util.LinkedHashMap<>(64,0.75f,true){
        @Override protected boolean removeEldestEntry(Map.Entry<io.github.litematicrender.render.scene.SectionVisibility.Position,io.github.litematicrender.render.scene.ScenePicker> eldest){return size()>64;}
    };
    private StreamMeshExporter.Index streamIndex;
    private String streamKey;
    private boolean streamRealLighting;
    private boolean sceneRealLighting;
    private boolean sceneLightingEnabled=true,streamLightingEnabled=true;

    private boolean sceneFromMesh;


    private LitematicaSchematic schematic;
    private Path schematicPath;
    private io.github.litematicrender.schematic.ProjectionEdits edits;
    private io.github.litematicrender.schematic.ProjectionEdits.Clipboard editClipboard;
    private Path editWorkingPath;
    private boolean editsDirty;
    private SceneBuilder editBaseBuilder;
    private int editRevision;
    private io.github.litematicrender.render.Image editAtlasImage;
    private int editAtlasTick;
    private Path editAtlasPath;
    private long schematicStamp;
    private String schematicDigest,loadedResourceFingerprint;
    private io.github.litematicrender.world.VersionCompatibility.Config versionConfig = io.github.litematicrender.world.VersionCompatibility.Config.DEFAULT;
    private String materializedMappingFingerprint = "";
    private SceneCache diskCache;
    private String rendererFingerprint;
    private io.github.litematicrender.render.skin.SkinResolver streamSkins;
    private volatile java.util.function.Consumer<Map<String,Object>> eventSink = evt -> {};
    private volatile PreviewJob previewJob;
    private static final class PreviewJob {
        final String id=java.util.UUID.randomUUID().toString();
        volatile boolean cancelled,finished;volatile Thread thread;volatile String stage="queued",error="";volatile Map<String,Object> overview,full;volatile Path directory;
        volatile Map<String,Object> live;volatile long committedBytes,viewRevision;volatile int total,lastNotifiedPublished=-1;volatile String lastNotifiedStage="";volatile PreviewPriority view;
        final List<StreamMeshExporter.Entry> entries=new ArrayList<>();
    }
    @FunctionalInterface private interface BeforeBuild {io.github.litematicrender.render.scene.OverviewMesh run()throws Exception;}

    public RenderEngine(Path home) {
        this.home = home;
    }

    private String materialKey;private Map<String,Object> materialReport;
    public synchronized Map<String,Object> materials()throws Exception {
        return materials(false,true);
    }
    public synchronized Map<String,Object> materials(boolean waterAsIce)throws Exception {
        return materials(waterAsIce,true);
    }
    public synchronized Map<String,Object> materials(boolean waterAsIce,boolean includeIcons)throws Exception {
        ensureResources();if(schematic==null)throw new IllegalStateException("请先打开投影");
        String key=schematicPath+"|"+schematicDigest+"|"+editRevision+"|"+System.identityHashCode(registry)+"|"+versionConfig.fingerprint()+"|"+includeIcons;
        if(!key.equals(materialKey)){materialReport=new MaterialList(resources,home).collect(schematic,includeIcons);materialKey=key;}
        return waterAsIce?MaterialList.waterAsIce(materialReport):materialReport;
    }
    public synchronized Map<String,Object> exportMaterials(Path output,String scope)throws Exception {
        return exportMaterials(output,scope,false);
    }
    public synchronized Map<String,Object> exportMaterials(Path output,String scope,boolean waterAsIce)throws Exception {
        var report=materials(waterAsIce);var files=new ArrayList<String>();
        if(scope.equals("separate")){
            String name=output.getFileName().toString();int dot=name.lastIndexOf('.');if(dot<0)throw new IllegalArgumentException("请使用 XLSX 或 CSV 扩展名");
            for(String kind:List.of("building","contents")) {
                String suffix=kind.equals("building")?"-建材":"-容器内容物";Path file=output.resolveSibling(name.substring(0,dot)+suffix+name.substring(dot));
                MaterialExporter.write(file,report,kind,schematicPath.getFileName().toString());files.add(file.toAbsolutePath().toString());
            }
        }else{MaterialExporter.write(output,report,scope,schematicPath.getFileName().toString());files.add(output.toAbsolutePath().toString());}
        return Map.of("files",files);
    }
    public Path home() {
        return this.home;
    }
    public void invalidateScene() { cancelPreview(); synchronized(this) { this.scene=null;this.sceneKey=null; } }
    public void releaseStreaming(){ cancelPreview(); synchronized(this) { clearStream(); } }
    /** 分页返回搜索位置，避免保留数百万匹配坐标。 */
    public synchronized Map<String,Object> searchBlocks(String query,int offset)throws Exception {
        ensureResources();if(schematic==null)throw new IllegalStateException("请先打开投影");
        query=query.trim().toLowerCase(java.util.Locale.ROOT);if(query.isEmpty()||query.length()>128||offset<0)throw new IllegalArgumentException("请输入有效的方块名称或 ID");
        var names=new java.util.HashMap<String,String>();
        for(String lang:List.of("en_us","zh_cn")){var stack=resources.getResourceStack("minecraft","lang/"+lang+".json");for(int i=stack.size()-1;i>=0;i--)try{io.github.litematicrender.util.MiniJson.parseObject(new String(stack.get(i),java.nio.charset.StandardCharsets.UTF_8)).forEach((k,v)->{if(v instanceof String t)names.put(k,t);});}catch(Exception ignored){}}
        final String q=query;long[] count={0};var results=new ArrayList<Map<String,Object>>();
        for(var region:schematic.regions().values()){
            var matches=new java.util.HashMap<String,Boolean>();var labels=new java.util.HashMap<String,String>();
            for(var state:region.blocks.palette){
                String id=state.blockId;
                String name=names.get("block."+id.replace(':','.'));
                if(name==null){
                    String fb=io.github.litematicrender.world.VersionCompatibility.canonicalItemId(id);
                    if(fb!=null&&!fb.equals(id))name=names.get("block."+fb.replace(':','.'));
                }
                if(name==null)name=id;
                labels.put(id,name);
                matches.put(id,id.toLowerCase(java.util.Locale.ROOT).contains(q)||name.toLowerCase(java.util.Locale.ROOT).contains(q));
            }
            if(!matches.containsValue(true))continue;var origin=region.blockOrigin();
            region.blocks.forEachNonAir((x,y,z,b)->{if(!matches.getOrDefault(b.blockId,false))return;long n=count[0]++;if(n>=offset&&results.size()<10000)results.add(Map.of("position",List.of(origin.x()+x,origin.y()+y,origin.z()+z),"id",b.blockId,"name",labels.get(b.blockId),"state",b.propertyString()));});
        }
        return Map.of("total",count[0],"offset",offset,"limit",10000,"results",results);
    }
    public synchronized Map<String,Object> editPick(double[] origin,double[] direction,double maximum,double[] min,double[] max)throws Exception {
        if(schematic==null)throw new IllegalStateException("请先打开投影");
        double length=0;for(int a=0;a<3;a++){if(!Double.isFinite(origin[a])||Math.abs(origin[a])>30000000||!Double.isFinite(direction[a]))throw new IllegalArgumentException("无效射线");length+=direction[a]*direction[a];}
        length=Math.sqrt(length);if(length<1e-12||!Double.isFinite(length)||!Double.isFinite(maximum)||maximum<=0)throw new IllegalArgumentException("无效射线");maximum=Math.min(65536,maximum);
        int[] cell=new int[3],step=new int[3],face={0,0,0};double[] next=new double[3],delta=new double[3];
        for(int a=0;a<3;a++){double d=direction[a]/length;cell[a]=(int)Math.floor(origin[a]);step[a]=d>0?1:d<0?-1:0;delta[a]=d==0?Double.POSITIVE_INFINITY:Math.abs(1/d);next[a]=d==0?Double.POSITIVE_INFINITY:((d>0?cell[a]+1:cell[a])-origin[a])/d;}
        var regions=new ArrayList<>(schematic.regions().values());double distance=0;
        for(int n=0;n<200000&&distance<=maximum;n++){
            boolean visible=true;for(int a=0;a<3;a++)if(min!=null&&(cell[a]<min[a]||cell[a]>=max[a]))visible=false;
            if(visible)for(int i=regions.size()-1;i>=0;i--){var r=regions.get(i);var p=r.blockOrigin();int x=cell[0]-p.x(),y=cell[1]-p.y(),z=cell[2]-p.z();if(x<0||y<0||z<0||x>=r.blocks.sizeX||y>=r.blocks.sizeY||z>=r.blocks.sizeZ)continue;
                var state=r.blocks.get(x,y,z);if(state.isAir())break;
                return Map.of("hit",true,"position",List.of(cell[0],cell[1],cell[2]),"face",List.of(face[0],face[1],face[2]),"id",state.blockId,"states",r.storedProperties(x,y,z),"point",List.of(origin[0]+direction[0]/length*distance,origin[1]+direction[1]/length*distance,origin[2]+direction[2]/length*distance));
            }
            int a=next[0]<=next[1]&&next[0]<=next[2]?0:next[1]<=next[2]?1:2;distance=next[a];cell[a]+=step[a];next[a]+=delta[a];java.util.Arrays.fill(face,0);face[a]=-step[a];
        }
        return Map.of("hit",false);
    }
    private io.github.litematicrender.nbt.NbtCompound editValue(Map<String,Object> request){
        String id=io.github.litematicrender.util.MiniJson.asString(request.get("id"),"minecraft:air");if(!id.contains(":"))id="minecraft:"+id;if(!id.matches("[a-z0-9_.-]+:[a-z0-9_./-]+"))throw new IllegalArgumentException("无效方块 ID");
        var value=new io.github.litematicrender.nbt.NbtCompound().putString("Name",id);var props=new io.github.litematicrender.nbt.NbtCompound();var input=io.github.litematicrender.util.MiniJson.asObject(request.get("states"));if(input!=null){if(input.size()>64)throw new IllegalArgumentException("状态过多");for(var e:input.entrySet()){String text=String.valueOf(e.getValue());if(!e.getKey().matches("[a-z0-9_]+")||!text.matches("[a-z0-9_-]{1,64}"))throw new IllegalArgumentException("无效状态");props.putString(e.getKey(),text);}}return value.put("Properties",props);
    }
    private static int[] editPosition(Object raw){var values=io.github.litematicrender.util.MiniJson.asArray(raw);if(values==null||values.size()!=3)throw new IllegalArgumentException("无效坐标");int[] xyz=new int[3];for(int i=0;i<3;i++){Object value=values.get(i);if(!(value instanceof Number num)||!Double.isFinite(num.doubleValue())||num.doubleValue()!=num.intValue()||Math.abs(num.doubleValue())>30000000)throw new IllegalArgumentException("坐标超出范围");xyz[i]=num.intValue();}return xyz;}
    private static void checkEditSelection(Object raw,java.util.Collection<io.github.litematicrender.world.Vec3i> positions){
        if(raw==null)return;var bounds=io.github.litematicrender.util.MiniJson.asObject(raw);if(bounds==null)throw new IllegalArgumentException("无效渲染选区");
        double[][] limits=new double[2][3];int side=0;
        for(String name:List.of("min","max")){var values=io.github.litematicrender.util.MiniJson.asArray(bounds.get(name));if(values==null||values.size()!=3)throw new IllegalArgumentException("无效渲染选区");for(int axis=0;axis<3;axis++){if(!(values.get(axis) instanceof Number value)||!Double.isFinite(value.doubleValue()))throw new IllegalArgumentException("无效渲染选区");limits[side][axis]=value.doubleValue();}side++;}
        for(int axis=0;axis<3;axis++)if(limits[0][axis]>=limits[1][axis])throw new IllegalArgumentException("无效渲染选区");
        for(var position:positions){int[] p={position.x(),position.y(),position.z()};for(int axis=0;axis<3;axis++)if(p[axis]<limits[0][axis]||p[axis]>=limits[1][axis])throw new IllegalArgumentException("联动修改超出当前渲染选区，请扩大范围后再操作。");}
    }
    private Path resolveEditWorkingPath(){
        String custom=System.getProperty("litematicrender.editDir","").trim();
        Path dir=custom.isEmpty()?home.resolve("renders/.edit"):Path.of(custom);
        return dir.resolve("current.litematic").toAbsolutePath().normalize();
    }
    private void ensureEdits()throws Exception{
        if(schematic==null)throw new IllegalStateException("请先打开投影");
        if(edits==null){edits=new io.github.litematicrender.schematic.ProjectionEdits(schematicPath);editWorkingPath=resolveEditWorkingPath();}
        if(!editsDirty){var base=streamBuilder!=null?streamBuilder:sceneBuilder;if(base!=null)editBaseBuilder=base;}
    }
    private void applyMutatedSchematic()throws Exception{
        schematic=io.github.litematicrender.schematic.LitematicaSchematic.fromData(edits.data());
        schematic.materialize(registry,this.versionConfig);
        editsDirty=true;editRevision++;materialKey=null;inspector=null;
        scene=null;sceneKey=null;selectedScene=null;selectedSceneKey=null;pickedScene=null;picker=null;
    }
    public synchronized Map<String,Object> editBlock(Map<String,Object> request)throws Exception {
        ensureEdits();
        var checkpoint=edits.checkpoint();var previous=schematic;
        try{
            String action=io.github.litematicrender.util.MiniJson.asString(request.get("action"),"set");boolean changed=false;
            if(action.equals("undo"))changed=edits.undo();else if(action.equals("redo"))changed=edits.redo();else if(action.equals("set")){
                var changes=io.github.litematicrender.util.MiniJson.asArray(request.get("changes"));if(changes==null)changes=List.of(request);if(changes.size()>64)throw new IllegalArgumentException("一次修改方块过多（单次最多 64 格）");
                var requested=new LinkedHashMap<io.github.litematicrender.world.Vec3i,io.github.litematicrender.nbt.NbtCompound>();
                for(Object raw:changes){var change=io.github.litematicrender.util.MiniJson.asObject(raw);if(change==null)throw new IllegalArgumentException("无效修改");int[] p=editPosition(change.get("position"));requested.put(new io.github.litematicrender.world.Vec3i(p[0],p[1],p[2]),editValue(change));}
                var planned=io.github.litematicrender.schematic.PistonEdits.plan(edits,requested);checkEditSelection(request.get("selection"),planned.keySet());
                for(var entry:planned.entrySet()){var p=entry.getKey();changed|=edits.set(new int[]{p.x(),p.y(),p.z()},entry.getValue());}edits.squash(checkpoint,changed);
            }else throw new IllegalArgumentException("未知编辑操作");
            var result=new LinkedHashMap<String,Object>(edits.status());result.put("changed",changed);result.put("path",schematicPath.toAbsolutePath().toString());
            if(changed){applyMutatedSchematic();result.put("revision",editRevision);result.put("info",editInfo());result.put("rebuildRequired",edits.requiresRebuild());}
            return result;
        }catch(Exception error){edits.restore(checkpoint);schematic=previous;throw error;}
    }
    private Map<String,Object> editInfo(){var md=schematic.metadata();return Map.of("name",md.name,"author","LiteKinda","size",Map.of("x",md.enclosingSize.x(),"y",md.enclosingSize.y(),"z",md.enclosingSize.z()),"regionCount",md.regionCount,"totalBlocks",md.totalBlocks);}
    public synchronized Map<String,Object> commitEdits()throws Exception {
        return commitEdits(false);
    }
    public synchronized Map<String,Object> commitEdits(boolean rebasePreview)throws Exception {
        if(!editsDirty)return Map.of("changed",false,"path",schematicPath==null?"":schematicPath.toAbsolutePath().toString());
        edits.write(editWorkingPath);var info=open(editWorkingPath);editsDirty=false;if(rebasePreview)edits.clearPreview();editAtlasImage=null;var result=new LinkedHashMap<String,Object>();result.put("changed",true);result.put("path",editWorkingPath.toString());result.put("info",info);if(edits!=null)result.put("placements",edits.placementsSummary());return result;
    }
    public synchronized Map<String,Object> editStates(List<Object> positions){
        var result=new ArrayList<Map<String,Object>>();if(positions==null||positions.size()>64)throw new IllegalArgumentException("无效坐标列表");
        for(Object raw:positions){int[] p=editPosition(raw);var state=stateAt(p);result.add(Map.of("position",List.of(p[0],p[1],p[2]),"id",state.blockId,"states",statePropertiesAt(p)));}return Map.of("blocks",result);
    }
    private io.github.litematicrender.world.BlockState stateAt(int[] p){var regions=new ArrayList<>(schematic.regions().values());for(int i=regions.size()-1;i>=0;i--){var r=regions.get(i);var o=r.blockOrigin();int x=p[0]-o.x(),y=p[1]-o.y(),z=p[2]-o.z();if(x>=0&&y>=0&&z>=0&&x<r.blocks.sizeX&&y<r.blocks.sizeY&&z<r.blocks.sizeZ)return r.blocks.get(x,y,z);}return io.github.litematicrender.world.BlockState.air();}
    private Map<String,String> statePropertiesAt(int[] p){var regions=new ArrayList<>(schematic.regions().values());for(int i=regions.size()-1;i>=0;i--){var r=regions.get(i);var o=r.blockOrigin();int x=p[0]-o.x(),y=p[1]-o.y(),z=p[2]-o.z();if(x>=0&&y>=0&&z>=0&&x<r.blocks.sizeX&&y<r.blocks.sizeY&&z<r.blocks.sizeZ)return r.storedProperties(x,y,z);}return Map.of();}
    public synchronized Map<String,Object> editRegion(Map<String,Object> request)throws Exception {
        ensureEdits();
        var bounds=io.github.litematicrender.util.MiniJson.asObject(request.get("selection"));
        if(bounds==null)throw new IllegalArgumentException("请先设置选区范围");
        var minRaw=io.github.litematicrender.util.MiniJson.asArray(bounds.get("min"));var maxRaw=io.github.litematicrender.util.MiniJson.asArray(bounds.get("max"));
        if(minRaw==null||maxRaw==null||minRaw.size()!=3||maxRaw.size()!=3)throw new IllegalArgumentException("无效的选区范围");
        int[] min=new int[3],max=new int[3];for(int i=0;i<3;i++){min[i]=((Number)minRaw.get(i)).intValue();max[i]=((Number)maxRaw.get(i)).intValue();}
        String action=io.github.litematicrender.util.MiniJson.asString(request.get("action"),"set");
        if(!action.equals("set")&&!action.equals("replace"))throw new IllegalArgumentException("未知批量编辑操作");
        var targetObj=io.github.litematicrender.util.MiniJson.asObject(request.get("target"));if(targetObj==null)throw new IllegalArgumentException("请指定目标方块");
        var targetValue=editValue(targetObj);
        java.util.function.Predicate<String> filter=null;
        if(action.equals("replace")){
            String from=io.github.litematicrender.util.MiniJson.asString(request.get("from"),null);
            if(from!=null&&!from.isBlank()){
                String norm=from.trim().toLowerCase(java.util.Locale.ROOT);
                if(!norm.contains(":"))norm="minecraft:"+norm;
                final String matchId=norm;filter=id->id.equals(matchId);
            }else filter=id->!java.util.Set.of("minecraft:air","minecraft:cave_air","minecraft:void_air").contains(id);
        }
        var checkpoint=edits.checkpoint();var previous=schematic;
        try{
            int count=edits.fillRegion(min,max,targetValue,filter);
            boolean changed=count>0;
            var result=new LinkedHashMap<String,Object>(edits.status());
            result.put("changed",changed);result.put("count",count);result.put("path",schematicPath.toAbsolutePath().toString());
            if(changed){applyMutatedSchematic();result.put("revision",editRevision);result.put("info",editInfo());result.put("rebuildRequired",edits.requiresRebuild());}
            return result;
        }catch(Exception error){edits.restore(checkpoint);schematic=previous;throw error;}
    }

    /** 创世神扩展批量放置与删除指令：walls/faces/hollow/clear/overlay/center/line/cyl/hcyl/sphere/hsphere/stack/move/removenear。 */
    public synchronized Map<String,Object> editShape(Map<String,Object> request)throws Exception {
        ensureEdits();
        String action=io.github.litematicrender.util.MiniJson.asString(request.get("action"),"").trim().toLowerCase(java.util.Locale.ROOT);
        if(action.isEmpty())throw new IllegalArgumentException("缺少批量编辑操作类型");
        var checkpoint=edits.checkpoint();var previous=schematic;
        try{
            int count=0;
            var airNbt=new io.github.litematicrender.nbt.NbtCompound().putString("Name","minecraft:air");
            if(action.equals("clear")||action.equals("remove")){
                int[][] mm=selectionIntBounds(request.get("selection"));
                String from=io.github.litematicrender.util.MiniJson.asString(request.get("from"),null);
                java.util.function.Predicate<String> filter=null;
                if(from!=null&&!from.isBlank()){
                    String norm=from.trim().toLowerCase(java.util.Locale.ROOT);if(!norm.contains(":"))norm="minecraft:"+norm;
                    final String matchId=norm;filter=id->id.equals(matchId);
                }
                count=edits.fillRegion(mm[0],mm[1],airNbt,filter);
            }else if(action.equals("removenear")){
                int[] c=editPosition(request.get("center"));
                int r=Math.max(1,Math.min(64,io.github.litematicrender.util.MiniJson.asInt(request.get("radius"),10)));
                String from=io.github.litematicrender.util.MiniJson.asString(request.get("from"),null);
                String matchId=null;
                if(from!=null&&!from.isBlank()){matchId=from.trim().toLowerCase(java.util.Locale.ROOT);if(!matchId.contains(":"))matchId="minecraft:"+matchId;}
                var writes=new LinkedHashMap<Vec3i,io.github.litematicrender.nbt.NbtCompound>();
                double r2=(double)r*r;
                for(int y=c[1]-r;y<=c[1]+r;y++)for(int z=c[2]-r;z<=c[2]+r;z++)for(int x=c[0]-r;x<=c[0]+r;x++){
                    double dx=x-c[0],dy=y-c[1],dz=z-c[2];if(dx*dx+dy*dy+dz*dz>r2)continue;
                    var st=stateAt(new int[]{x,y,z});if(st.isAir())continue;
                    if(matchId!=null&&!st.blockId.equals(matchId))continue;
                    writes.put(new Vec3i(x,y,z),airNbt);
                }
                count=edits.applySparseEdits(writes,null);
            }else if(action.equals("walls")||action.equals("faces")||action.equals("outline")){
                int[][] mm=selectionIntBounds(request.get("selection"));int[] min=mm[0],max=mm[1];
                var targetObj=io.github.litematicrender.util.MiniJson.asObject(request.get("target"));if(targetObj==null)throw new IllegalArgumentException("请指定目标方块");
                var targetVal=editValue(targetObj);
                boolean includeCaps=!action.equals("walls");
                long vol=(long)(max[0]-min[0])*(max[1]-min[1])*(max[2]-min[2]);if(vol>4_000_000L)throw new IllegalArgumentException("选区范围过大");
                var writes=new LinkedHashMap<Vec3i,io.github.litematicrender.nbt.NbtCompound>();
                for(int y=min[1];y<max[1];y++)for(int z=min[2];z<max[2];z++)for(int x=min[0];x<max[0];x++){
                    boolean wall=x==min[0]||x==max[0]-1||z==min[2]||z==max[2]-1;
                    boolean cap=includeCaps&&(y==min[1]||y==max[1]-1);
                    if(wall||cap)writes.put(new Vec3i(x,y,z),targetVal);
                }
                count=edits.applySparseEdits(writes,null);
            }else if(action.equals("hollow")){
                int[][] mm=selectionIntBounds(request.get("selection"));int[] min=mm[0],max=mm[1];
                int t=Math.max(1,Math.min(16,io.github.litematicrender.util.MiniJson.asInt(request.get("thickness"),1)));
                var targetObj=io.github.litematicrender.util.MiniJson.asObject(request.get("target"));
                var fillVal=targetObj!=null?editValue(targetObj):airNbt;
                int[] inMin={min[0]+t,min[1]+t,min[2]+t},inMax={max[0]-t,max[1]-t,max[2]-t};
                if(inMin[0]<inMax[0]&&inMin[1]<inMax[1]&&inMin[2]<inMax[2]){
                    count=edits.fillRegion(inMin,inMax,fillVal,null);
                }
            }else if(action.equals("overlay")){
                int[][] mm=selectionIntBounds(request.get("selection"));int[] min=mm[0],max=mm[1];
                var targetObj=io.github.litematicrender.util.MiniJson.asObject(request.get("target"));if(targetObj==null)throw new IllegalArgumentException("请指定目标方块");
                var targetVal=editValue(targetObj);
                long area=(long)(max[0]-min[0])*(max[2]-min[2]);if(area>250_000L)throw new IllegalArgumentException("选区水平面积过大（上限 250,000 格）");
                var writes=new LinkedHashMap<Vec3i,io.github.litematicrender.nbt.NbtCompound>();
                for(int z=min[2];z<max[2];z++)for(int x=min[0];x<max[0];x++){
                    for(int y=max[1]-1;y>=min[1];y--){
                        var st=stateAt(new int[]{x,y,z});
                        if(!st.isAir()){
                            if(stateAt(new int[]{x,y+1,z}).isAir())writes.put(new Vec3i(x,y+1,z),targetVal);
                            break;
                        }
                    }
                }
                count=edits.applySparseEdits(writes,null);
            }else if(action.equals("center")){
                int[][] mm=selectionIntBounds(request.get("selection"));int[] min=mm[0],max=mm[1];
                var targetObj=io.github.litematicrender.util.MiniJson.asObject(request.get("target"));if(targetObj==null)throw new IllegalArgumentException("请指定目标方块");
                var targetVal=editValue(targetObj);
                var writes=new LinkedHashMap<Vec3i,io.github.litematicrender.nbt.NbtCompound>();
                int x0=(min[0]+max[0]-1)/2,x1=(min[0]+max[0])/2;
                int y0=(min[1]+max[1]-1)/2,y1=(min[1]+max[1])/2;
                int z0=(min[2]+max[2]-1)/2,z1=(min[2]+max[2])/2;
                for(int y=y0;y<=y1;y++)for(int z=z0;z<=z1;z++)for(int x=x0;x<=x1;x++)writes.put(new Vec3i(x,y,z),targetVal);
                count=edits.applySparseEdits(writes,null);
            }else if(action.equals("line")){
                int[] p1=editPosition(request.get("fromPos")),p2=editPosition(request.get("toPos"));
                var targetObj=io.github.litematicrender.util.MiniJson.asObject(request.get("target"));if(targetObj==null)throw new IllegalArgumentException("请指定目标方块");
                var targetVal=editValue(targetObj);
                int dx=Math.abs(p2[0]-p1[0]),dy=Math.abs(p2[1]-p1[1]),dz=Math.abs(p2[2]-p1[2]);
                int steps=Math.max(dx,Math.max(dy,dz));if(steps>16384)throw new IllegalArgumentException("线段过长（上限 16384 格）");
                var writes=new LinkedHashMap<Vec3i,io.github.litematicrender.nbt.NbtCompound>();
                for(int i=0;i<=steps;i++){
                    double t=steps==0?0:(double)i/steps;
                    int x=(int)Math.round(p1[0]+(p2[0]-p1[0])*t),y=(int)Math.round(p1[1]+(p2[1]-p1[1])*t),z=(int)Math.round(p1[2]+(p2[2]-p1[2])*t);
                    writes.put(new Vec3i(x,y,z),targetVal);
                }
                count=edits.applySparseEdits(writes,null);
            }else if(action.equals("cyl")||action.equals("hcyl")){
                int[] c=editPosition(request.get("center"));
                double r=Math.max(0.5,Math.min(64.0,io.github.litematicrender.util.MiniJson.asDouble(request.get("radius"),3)));
                int h=Math.max(1,Math.min(128,io.github.litematicrender.util.MiniJson.asInt(request.get("height"),1)));
                var targetObj=io.github.litematicrender.util.MiniJson.asObject(request.get("target"));if(targetObj==null)throw new IllegalArgumentException("请指定目标方块");
                var targetVal=editValue(targetObj);
                boolean hollow=action.equals("hcyl");
                int ri=(int)Math.ceil(r);double rOut=(r+0.5)*(r+0.5),rIn=Math.max(0,r-0.5)*Math.max(0,r-0.5);
                var writes=new LinkedHashMap<Vec3i,io.github.litematicrender.nbt.NbtCompound>();
                for(int dy=0;dy<h;dy++)for(int dz=-ri;dz<=ri;dz++)for(int dx=-ri;dx<=ri;dx++){
                    double d2=(double)dx*dx+(double)dz*dz;
                    if(d2<=rOut&&(!hollow||d2>=rIn))writes.put(new Vec3i(c[0]+dx,c[1]+dy,c[2]+dz),targetVal);
                }
                count=edits.applySparseEdits(writes,null);
            }else if(action.equals("sphere")||action.equals("hsphere")){
                int[] c=editPosition(request.get("center"));
                double r=Math.max(0.5,Math.min(48.0,io.github.litematicrender.util.MiniJson.asDouble(request.get("radius"),3)));
                var targetObj=io.github.litematicrender.util.MiniJson.asObject(request.get("target"));if(targetObj==null)throw new IllegalArgumentException("请指定目标方块");
                var targetVal=editValue(targetObj);
                boolean hollow=action.equals("hsphere");
                int ri=(int)Math.ceil(r);double rOut=(r+0.5)*(r+0.5),rIn=Math.max(0,r-0.5)*Math.max(0,r-0.5);
                var writes=new LinkedHashMap<Vec3i,io.github.litematicrender.nbt.NbtCompound>();
                for(int dy=-ri;dy<=ri;dy++)for(int dz=-ri;dz<=ri;dz++)for(int dx=-ri;dx<=ri;dx++){
                    double d2=(double)dx*dx+(double)dy*dy+(double)dz*dz;
                    if(d2<=rOut&&(!hollow||d2>=rIn))writes.put(new Vec3i(c[0]+dx,c[1]+dy,c[2]+dz),targetVal);
                }
                count=edits.applySparseEdits(writes,null);
            }else if(action.equals("stack")){
                int[][] mm=selectionIntBounds(request.get("selection"));
                int[] dir=editPosition(request.get("direction"));
                int n=io.github.litematicrender.util.MiniJson.asInt(request.get("count"),1);
                count=edits.stackRegion(mm[0],mm[1],dir,n);
            }else if(action.equals("move")){
                int[][] mm=selectionIntBounds(request.get("selection"));
                int[] offset=editPosition(request.get("offset"));
                var fillObj=io.github.litematicrender.util.MiniJson.asObject(request.get("fill"));
                count=edits.moveRegion(mm[0],mm[1],offset,fillObj!=null?editValue(fillObj):airNbt);
            }else throw new IllegalArgumentException("未知的批量形状编辑指令："+action);
            boolean changed=count>0;
            var result=new LinkedHashMap<String,Object>(edits.status());
            result.put("changed",changed);result.put("count",count);result.put("path",schematicPath.toAbsolutePath().toString());
            if(changed){applyMutatedSchematic();result.put("revision",editRevision);result.put("info",editInfo());result.put("rebuildRequired",edits.requiresRebuild());}
            return result;
        }catch(Exception error){edits.restore(checkpoint);schematic=previous;throw error;}
    }

    public synchronized Map<String,Object> clipboardOp(Map<String,Object> request)throws Exception {
        ensureEdits();
        String action=io.github.litematicrender.util.MiniJson.asString(request.get("action"),"").trim().toLowerCase(java.util.Locale.ROOT);
        if(action.equals("copy")||action.equals("cut")){
            int[][] mm=selectionIntBounds(request.get("selection"));
            var clip=edits.copyRegion(mm[0],mm[1]);
            editClipboard=clip;
            var result=new LinkedHashMap<String,Object>(edits.status());
            result.put("copied",clip.blocks().size());
            result.put("size",List.of(clip.size()[0],clip.size()[1],clip.size()[2]));
            result.put("changed",false);
            if(action.equals("cut")){
                var checkpoint=edits.checkpoint();var previous=schematic;
                try{
                    int cleared=edits.fillRegion(mm[0],mm[1],new io.github.litematicrender.nbt.NbtCompound().putString("Name","minecraft:air"),null);
                    boolean changed=cleared>0;
                    result.putAll(edits.status());result.put("changed",changed);result.put("count",cleared);
                    if(changed){applyMutatedSchematic();result.put("revision",editRevision);result.put("info",editInfo());result.put("rebuildRequired",edits.requiresRebuild());}
                }catch(Exception error){edits.restore(checkpoint);schematic=previous;throw error;}
            }
            return result;
        }else if(action.equals("paste")){
            int[] origin=editPosition(request.get("origin"));
            boolean pasteAir=io.github.litematicrender.util.MiniJson.asBool(request.get("pasteAir"),false);
            var checkpoint=edits.checkpoint();var previous=schematic;
            try{
                int count=edits.pasteClipboard(origin,editClipboard,pasteAir);
                boolean changed=count>0;
                var result=new LinkedHashMap<String,Object>(edits.status());
                result.put("changed",changed);result.put("count",count);result.put("path",schematicPath.toAbsolutePath().toString());
                if(changed){applyMutatedSchematic();result.put("revision",editRevision);result.put("info",editInfo());result.put("rebuildRequired",edits.requiresRebuild());}
                return result;
            }catch(Exception error){edits.restore(checkpoint);schematic=previous;throw error;}
        }
        throw new IllegalArgumentException("未知剪贴板操作："+action);
    }

    private static int[][] selectionIntBounds(Object raw){
        var bounds=io.github.litematicrender.util.MiniJson.asObject(raw);if(bounds==null)throw new IllegalArgumentException("请先设置选区范围");
        var minRaw=io.github.litematicrender.util.MiniJson.asArray(bounds.get("min"));var maxRaw=io.github.litematicrender.util.MiniJson.asArray(bounds.get("max"));
        if(minRaw==null||maxRaw==null||minRaw.size()!=3||maxRaw.size()!=3)throw new IllegalArgumentException("无效的选区范围");
        int[] min=new int[3],max=new int[3];
        for(int i=0;i<3;i++){min[i]=((Number)minRaw.get(i)).intValue();max[i]=((Number)maxRaw.get(i)).intValue();if(min[i]>=max[i])throw new IllegalArgumentException("无效的选区范围");}
        return new int[][]{min,max};
    }

    public synchronized Map<String,Object> listPlacements()throws Exception {
        if(schematic==null)throw new IllegalStateException("请先打开投影");
        if(edits!=null)return Map.of("placements",edits.placementsSummary());
        int[] lo={Integer.MAX_VALUE,Integer.MAX_VALUE,Integer.MAX_VALUE},hi={Integer.MIN_VALUE,Integer.MIN_VALUE,Integer.MIN_VALUE};
        var keys=new ArrayList<String>();
        for(var entry:schematic.regions().entrySet()){
            keys.add(entry.getKey());
            var r=entry.getValue();var o=r.blockOrigin();
            lo[0]=Math.min(lo[0],o.x());lo[1]=Math.min(lo[1],o.y());lo[2]=Math.min(lo[2],o.z());
            hi[0]=Math.max(hi[0],o.x()+r.blocks.sizeX);hi[1]=Math.max(hi[1],o.y()+r.blocks.sizeY);hi[2]=Math.max(hi[2],o.z()+r.blocks.sizeZ);
        }
        if(keys.isEmpty())return Map.of("placements",List.of());
        var item=new LinkedHashMap<String,Object>();
        String displayName=schematic.metadata().name;
        if((displayName==null||displayName.isBlank()||"?".equals(displayName)||"unnamed".equalsIgnoreCase(displayName.trim()))&&schematicPath!=null&&schematicPath.getFileName()!=null){
            String fn=schematicPath.getFileName().toString();int dot=fn.lastIndexOf('.');displayName=dot>0?fn.substring(0,dot):fn;
        }
        item.put("id","p1");item.put("name",displayName);item.put("path",schematicPath!=null?schematicPath.toAbsolutePath().toString():"");
        item.put("position",List.of(lo[0],lo[1],lo[2]));item.put("min",List.of(lo[0],lo[1],lo[2]));item.put("max",List.of(hi[0],hi[1],hi[2]));
        item.put("size",List.of(hi[0]-lo[0],hi[1]-lo[1],hi[2]-lo[2]));item.put("regionKeys",keys);
        return Map.of("placements",List.of(item));
    }

    public synchronized Map<String,Object> composeSchematics(Map<String,Object> request)throws Exception {
        ensureResources();
        var rawPaths=io.github.litematicrender.util.MiniJson.asArray(request.get("paths"));
        if(rawPaths==null||rawPaths.isEmpty())throw new IllegalArgumentException("请提供至少一个投影文件路径");
        var files=new ArrayList<Path>();
        for(Object o:rawPaths){if(o instanceof String s&&!s.isBlank())files.add(Path.of(s.trim()));}
        if(files.isEmpty())throw new IllegalArgumentException("投影文件路径列表为空");
        var rawPositions=io.github.litematicrender.util.MiniJson.asArray(request.get("positions"));
        List<int[]> positions=null;
        if(rawPositions!=null){
            positions=new ArrayList<>(rawPositions.size());
            for(Object o:rawPositions)positions.add(o==null?null:editPosition(o));
        }
        if(schematic==null){
            open(files.get(0));
            if(files.size()==1){
                ensureEdits();
                if(positions!=null&&!positions.isEmpty()&&positions.get(0)!=null){
                    edits.movePlacement("p1",positions.get(0));
                    applyMutatedSchematic();
                }
                var out=new LinkedHashMap<String,Object>(edits.status());
                out.put("changed",true);out.put("rebuildRequired",true);out.put("info",editInfo());out.put("revision",editRevision);
                return out;
            }
            files=new ArrayList<>(files.subList(1,files.size()));
            if(positions!=null&&!positions.isEmpty())positions=new ArrayList<>(positions.subList(1,positions.size()));
        }
        ensureEdits();
        var checkpoint=edits.checkpoint();var previous=schematic;
        try{
            var list=edits.composeSchematics(files,positions);
            applyMutatedSchematic();
            var result=new LinkedHashMap<String,Object>(edits.status());
            result.put("changed",true);result.put("rebuildRequired",true);result.put("revision",editRevision);
            result.put("info",editInfo());result.put("placements",list);result.put("path",schematicPath.toAbsolutePath().toString());
            return result;
        }catch(Exception error){edits.restore(checkpoint);schematic=previous;throw error;}
    }

    public synchronized Map<String,Object> movePlacement(Map<String,Object> request)throws Exception {
        ensureEdits();
        String id=io.github.litematicrender.util.MiniJson.asString(request.get("id"),"");
        int[] target=editPosition(request.get("position"));
        var checkpoint=edits.checkpoint();var previous=schematic;
        try{
            var pl=edits.findPlacement(id);
            int[] delta=edits.movePlacementWithDelta(id,target);
            boolean changed=delta!=null;
            var result=new LinkedHashMap<String,Object>(edits.status());
            result.put("changed",changed);result.put("rebuildRequired",false);result.put("lightweight",true);
            if(changed){
                // 直接原地平移内存中的 Region 坐标与包围盒，不重新解包调色板、不重算光照与网格。
                if(pl!=null){
                    for(String key:pl.regionKeys()){
                        var region=schematic.regions().get(key);
                        if(region!=null)region.position=new Vec3i(region.position.x()+delta[0],region.position.y()+delta[1],region.position.z()+delta[2]);
                    }
                    int[] lo={Integer.MAX_VALUE,Integer.MAX_VALUE,Integer.MAX_VALUE},hi={Integer.MIN_VALUE,Integer.MIN_VALUE,Integer.MIN_VALUE};
                    for(var r:schematic.regions().values()){
                        var o=r.blockOrigin();
                        lo[0]=Math.min(lo[0],o.x());lo[1]=Math.min(lo[1],o.y());lo[2]=Math.min(lo[2],o.z());
                        hi[0]=Math.max(hi[0],o.x()+r.blocks.sizeX-1);hi[1]=Math.max(hi[1],o.y()+r.blocks.sizeY-1);hi[2]=Math.max(hi[2],o.z()+r.blocks.sizeZ-1);
                    }
                    if(lo[0]!=Integer.MAX_VALUE)schematic.metadata().enclosingSize=new Vec3i(hi[0]-lo[0]+1,hi[1]-lo[1]+1,hi[2]-lo[2]+1);
                }else{
                    applyMutatedSchematic();
                }
                editsDirty=true;editRevision++;materialKey=null;inspector=null;
                scene=null;sceneKey=null;selectedScene=null;selectedSceneKey=null;pickedScene=null;picker=null;
                result.put("revision",editRevision);result.put("info",editInfo());
            }
            return result;
        }catch(Exception error){edits.restore(checkpoint);schematic=previous;throw error;}
    }

    /** 按独立投影导出各自无光照网格（供 GPU 端实时矩阵平移，调整坐标时零重算）。 */
    public synchronized Map<String,Object> exportPlacementMeshes(Path directory,List<Object> requestedIds)throws Exception {
        ensureResources();
        ensureEdits();
        Files.createDirectories(directory);
        var filter=new java.util.HashSet<String>();
        if(requestedIds!=null)for(Object o:requestedIds)if(o instanceof String s&&!s.isBlank())filter.add(s);
        var shapes=editBaseBuilder!=null?editBaseBuilder.shapes():null;
        var summaryList=edits.placementsSummary();
        var exported=new ArrayList<Map<String,Object>>();
        for(var plMap:summaryList){
            String id=String.valueOf(plMap.get("id"));
            if(!filter.isEmpty()&&!filter.contains(id))continue;
            var pl=edits.findPlacement(id);
            if(pl==null)continue;
            var builder=new SceneBuilder(registry,baker,colormaps,atlas,shapes).lightingEnabled(false).realLighting(false);
            for(String key:pl.regionKeys()){
                var region=schematic.regions().get(key);
                if(region==null)continue;
                var o=region.blockOrigin();
                builder.addRegion(region,new int[]{o.x(),o.y(),o.z()});
            }
            var mesh=builder.build();
            Path meshFile=directory.resolve("placement-"+id.replaceAll("[^a-zA-Z0-9_-]","_")+".bin");
            MeshExporter.write(mesh,atlas,meshFile);
            var item=new LinkedHashMap<String,Object>(plMap);
            item.put("mesh",meshFile.toAbsolutePath().toString());
            item.put("quads",mesh.quadCount);
            exported.add(item);
        }
        Path atlasFile=directory.resolve("atlas.png");
        if(editAtlasImage!=atlas.stitched||editAtlasTick!=atlas.bakedTick()||!atlasFile.equals(editAtlasPath)||!Files.isRegularFile(atlasFile)){
            atlas.stitched.writePng(atlasFile);editAtlasImage=atlas.stitched;editAtlasTick=atlas.bakedTick();editAtlasPath=atlasFile;
        }
        var out=new LinkedHashMap<String,Object>();
        out.put("atlas",atlasFile.toAbsolutePath().toString());
        out.put("atlasRevision",atlas.bakedTick()+"|"+System.identityHashCode(atlas.stitched));
        out.put("placements",exported);
        out.put("allPlacements",summaryList);
        return out;
    }

    public synchronized Map<String,Object> removePlacement(Map<String,Object> request)throws Exception {
        ensureEdits();
        String id=io.github.litematicrender.util.MiniJson.asString(request.get("id"),"");
        var checkpoint=edits.checkpoint();var previous=schematic;
        try{
            boolean changed=edits.removePlacement(id);
            var result=new LinkedHashMap<String,Object>(edits.status());
            result.put("changed",changed);result.put("rebuildRequired",changed);
            if(changed){applyMutatedSchematic();result.put("revision",editRevision);result.put("info",editInfo());}
            return result;
        }catch(Exception error){edits.restore(checkpoint);schematic=previous;throw error;}
    }

    /** 读取指定三维范围 [min, max) 内的稀疏非空气方块（面向 MCP 结构理解）。 */
    public synchronized Map<String,Object> readRegion(double[] minimum,double[] maximum,int limit)throws Exception {
        if(schematic==null)throw new IllegalStateException("请先打开投影");
        if(minimum==null||maximum==null||minimum.length!=3||maximum.length!=3)throw new IllegalArgumentException("请提供有效的范围 min 与 max");
        int[] min={(int)Math.floor(minimum[0]),(int)Math.floor(minimum[1]),(int)Math.floor(minimum[2])};
        int[] max={(int)Math.ceil(maximum[0]),(int)Math.ceil(maximum[1]),(int)Math.ceil(maximum[2])};
        for(int i=0;i<3;i++)if(min[i]>=max[i])throw new IllegalArgumentException("无效的范围坐标");
        long volume=(long)(max[0]-min[0])*(max[1]-min[1])*(max[2]-min[2]);
        if(volume>4_000_000L)throw new IllegalArgumentException("读取范围过大（上限 4,000,000 格）");
        int cap=Math.max(1,Math.min(8192,limit<=0?2048:limit));
        long totalNonAir=0;
        var blocks=new ArrayList<Map<String,Object>>(Math.min(cap,256));
        for(var region:schematic.regions().values()){
            var o=region.blockOrigin();
            int x0=Math.max(0,min[0]-o.x()),y0=Math.max(0,min[1]-o.y()),z0=Math.max(0,min[2]-o.z());
            int x1=Math.min(region.blocks.sizeX,max[0]-o.x()),y1=Math.min(region.blocks.sizeY,max[1]-o.y()),z1=Math.min(region.blocks.sizeZ,max[2]-o.z());
            if(x0>=x1||y0>=y1||z0>=z1)continue;
            for(int y=y0;y<y1;y++)for(int z=z0;z<z1;z++)for(int x=x0;x<x1;x++){
                var b=region.blocks.get(x,y,z);
                if(b.isAir())continue;
                totalNonAir++;
                if(blocks.size()<cap){
                    var entry=new LinkedHashMap<String,Object>();
                    entry.put("position",List.of(o.x()+x,o.y()+y,o.z()+z));
                    entry.put("id",b.blockId);
                    var props=region.storedProperties(x,y,z);
                    if(!props.isEmpty())entry.put("states",props);
                    blocks.add(entry);
                }
            }
        }
        return Map.of("min",List.of(min[0],min[1],min[2]),"max",List.of(max[0],max[1],max[2]),"volume",volume,"totalNonAir",totalNonAir,"returned",blocks.size(),"truncated",totalNonAir>blocks.size(),"blocks",blocks);
    }
    public synchronized Map<String,Object> selectionStats(double[] minimum,double[] maximum,String query)throws Exception {
        ensureResources();if(schematic==null)throw new IllegalStateException("请先打开投影");
        if(minimum==null||maximum==null||minimum.length!=3||maximum.length!=3)throw new IllegalArgumentException("请先设置选区范围");
        int[] min={(int)Math.floor(minimum[0]),(int)Math.floor(minimum[1]),(int)Math.floor(minimum[2])};
        int[] max={(int)Math.ceil(maximum[0]),(int)Math.ceil(maximum[1]),(int)Math.ceil(maximum[2])};
        for(int i=0;i<3;i++)if(min[i]>=max[i])throw new IllegalArgumentException("无效的选区范围");
        var names=new java.util.HashMap<String,String>();
        for(String lang:List.of("en_us","zh_cn")){var stack=resources.getResourceStack("minecraft","lang/"+lang+".json");for(int i=stack.size()-1;i>=0;i--)try{io.github.litematicrender.util.MiniJson.parseObject(new String(stack.get(i),java.nio.charset.StandardCharsets.UTF_8)).forEach((k,v)->{if(v instanceof String t)names.put(k,t);});}catch(Exception ignored){}}
        String q=query==null?"":query.trim().toLowerCase(java.util.Locale.ROOT);
        long volume=(long)(max[0]-min[0])*(max[1]-min[1])*(max[2]-min[2]);
        long nonAir=0,matched=0;var counts=new java.util.HashMap<String,Long>();
        for(var region:schematic.regions().values()){
            var o=region.blockOrigin();
            int x0=Math.max(0,min[0]-o.x()),y0=Math.max(0,min[1]-o.y()),z0=Math.max(0,min[2]-o.z());
            int x1=Math.min(region.blocks.sizeX,max[0]-o.x()),y1=Math.min(region.blocks.sizeY,max[1]-o.y()),z1=Math.min(region.blocks.sizeZ,max[2]-o.z());
            if(x0>=x1||y0>=y1||z0>=z1)continue;
            var pal=region.blocks.palette;boolean[] palMatch=new boolean[pal.length];
            for(int i=0;i<pal.length;i++){var b=pal[i];if(b==null)continue;String id=b.blockId;String label=names.getOrDefault("block."+id.replace(':','.'),id);palMatch[i]=q.isEmpty()?!b.isAir():(id.toLowerCase(java.util.Locale.ROOT).contains(q)||label.toLowerCase(java.util.Locale.ROOT).contains(q));}
            for(int y=y0;y<y1;y++)for(int z=z0;z<z1;z++)for(int x=x0;x<x1;x++){
                int pid=LitematicaSchematic.getAt(region.blocks.storage,region.blocks.bits,((long)y*region.blocks.sizeZ+z)*region.blocks.sizeX+x);
                if(pid<0||pid>=pal.length)continue;var b=pal[pid];if(b==null)continue;
                if(!b.isAir()){nonAir++;counts.merge(b.blockId,1L,Long::sum);}
                if(palMatch[pid])matched++;
            }
        }
        var distribution=counts.entrySet().stream().sorted((a,b)->Long.compare(b.getValue(),a.getValue())).limit(25).map(e->Map.<String,Object>of("id",e.getKey(),"name",names.getOrDefault("block."+e.getKey().replace(':','.'),e.getKey()),"count",e.getValue())).toList();
        return Map.of("volume",volume,"nonAir",nonAir,"air",Math.max(0,volume-nonAir),"matched",matched,"uniqueBlocks",counts.size(),"distribution",distribution);
    }
    public synchronized Map<String,Object> editPatch(Path directory,double[] min,double[] max)throws Exception {
        if(edits==null)return Map.of("empty",true);if(edits.requiresRebuild())return Map.of("rebuildRequired",true,"cells",edits.previewCells().size(),"revision",editRevision);Files.createDirectories(directory);var cells=edits.previewCells();
        // 基础模型重建后接替补丁，避免连续编辑无限扩大局部模型。
        if(cells.size()>8192)return Map.of("rebuildRequired",true,"cells",cells.size(),"revision",editRevision);
        var shapes=editBaseBuilder!=null?editBaseBuilder.shapes():null;
        var builder=new SceneBuilder(registry,baker,colormaps,atlas,shapes);for(var r:schematic.regions().values()){var o=r.blockOrigin();builder.addRegion(r,new int[]{o.x(),o.y(),o.z()});}
        var mesh=builder.buildEditing(cells,editBaseBuilder,null,null);Path full=directory.resolve("patch.bin"),image=directory.resolve("atlas.png");MeshExporter.write(mesh,atlas,full);
        var result=new LinkedHashMap<String,Object>();result.put("mesh",full.toString());result.put("atlas",image.toString());result.put("atlasRevision",atlas.bakedTick()+"|"+System.identityHashCode(atlas.stitched));result.put("quads",mesh.quadCount);result.put("cells",cells.stream().map(p->List.of(p.x(),p.y(),p.z())).toList());result.put("revision",editRevision);
        if(min!=null){var selected=new SceneBuilder(registry,baker,colormaps,atlas,builder.shapes());for(var r:schematic.regions().values()){var o=r.blockOrigin();selected.addRegion(r,new int[]{o.x(),o.y(),o.z()});}var selectedMesh=selected.buildEditing(cells,builder,min,max);Path path=directory.resolve("selection.bin");MeshExporter.write(selectedMesh,atlas,path);result.put("selectionMesh",path.toString());}
        if(editAtlasImage!=atlas.stitched||editAtlasTick!=atlas.bakedTick()||!image.equals(editAtlasPath)||!Files.isRegularFile(image)){
            atlas.stitched.writePng(image);editAtlasImage=atlas.stitched;editAtlasTick=atlas.bakedTick();editAtlasPath=image;
        }
        return result;
    }
    public synchronized Map<String,Object> inspectPosition(int[] position){return inspectPosition(position,true);}
    public synchronized Map<String,Object> inspectPosition(int[] position,boolean includeIcons){return new BlockInspector(schematic,resources,includeIcons).inspectPosition(position[0],position[1],position[2]);}
    public synchronized Map<String,Object> exportEdited(Path output)throws Exception{
        if(schematic==null)throw new IllegalStateException("请先打开投影");
        var session=edits!=null?edits:new io.github.litematicrender.schematic.ProjectionEdits(schematicPath);session.write(output);return Map.of("path",output.toAbsolutePath().toString(),"author","LiteKinda");
    }
    /** 体素选点无需准备几何、光照或实体详情。 */
    public synchronized Map<String,Object> selectBlock(double[] origin,double[] direction,double maximum)throws Exception {
        if(schematic==null)throw new IllegalStateException("请先打开投影");
        double length=0;for(int i=0;i<3;i++){if(!Double.isFinite(origin[i])||Math.abs(origin[i])>30000000||!Double.isFinite(direction[i]))throw new IllegalArgumentException("无效的选择射线");length+=direction[i]*direction[i];}
        length=Math.sqrt(length);if(!Double.isFinite(length)||length<1e-12||!Double.isFinite(maximum)||maximum<=0)throw new IllegalArgumentException("无效的选择距离");maximum=Math.min(maximum,65536);
        int[] cell=new int[3],step=new int[3];double[] next=new double[3],delta=new double[3];
        for(int a=0;a<3;a++){double d=direction[a]/length;cell[a]=(int)Math.floor(origin[a]);step[a]=d>0?1:d<0?-1:0;delta[a]=d==0?Double.POSITIVE_INFINITY:Math.abs(1/d);next[a]=d==0?Double.POSITIVE_INFINITY:((d>0?cell[a]+1:cell[a])-origin[a])/d;}
        double distance=0;
        for(int n=0;n<200000&&distance<=maximum;n++){
            for(var region:schematic.regions().values()){
                var p=region.blockOrigin();int x=cell[0]-p.x(),y=cell[1]-p.y(),z=cell[2]-p.z();
                if(x<0||y<0||z<0||x>=region.blocks.sizeX||y>=region.blocks.sizeY||z>=region.blocks.sizeZ)continue;
                var block=region.blocks.get(x,y,z);if(!block.isAir()&&!List.of("minecraft:barrier","minecraft:light","minecraft:structure_void").contains(block.blockId))return Map.of("hit",true,"position",List.of(cell[0],cell[1],cell[2]));
            }
            int a=next[0]<=next[1]&&next[0]<=next[2]?0:next[1]<=next[2]?1:2;distance=next[a];cell[a]+=step[a];next[a]+=delta[a];
        }
        return Map.of("hit",false);
    }
    public synchronized Map<String,Object> pickBlock(double[] origin,double[] direction,double maximum) throws Exception {
        ensureResources();
        if(this.schematic==null)throw new IllegalStateException("请先打开投影");
        if(this.streamIndex!=null)return pickStream(origin,direction,maximum);
        SceneMesh mesh=sceneMesh();
        if(mesh!=this.pickedScene){
            this.picker=new io.github.litematicrender.render.scene.ScenePicker(mesh,this.atlas);
            this.inspector=new BlockInspector(this.schematic,this.resources);this.pickedScene=mesh;
        }
        return this.inspector.inspect(this.picker.pick(origin,direction,maximum));
    }
    private io.github.litematicrender.render.scene.ScenePicker streamPicker(io.github.litematicrender.render.scene.SectionVisibility.Position position) {
        return streamPickCache.computeIfAbsent(position,p->new io.github.litematicrender.render.scene.ScenePicker(streamBuilder.buildSection(p),atlas));
    }
    private Map<String,Object> pickStream(double[] origin,double[] direction,double maximum)throws Exception {
        if(streamBuilder==null){
            scene=null;sceneKey=null;streamPickCache.clear();
            streamBuilder=new SceneBuilder(registry,baker,colormaps,atlas).realLighting(streamRealLighting).lightingEnabled(streamLightingEnabled);
            if(streamSkins!=null)streamBuilder.skinSnapshot(streamSkins);
            for(var region:schematic.regions().values()){var p=region.blockOrigin();streamBuilder.addRegion(region,new int[]{p.x(),p.y(),p.z()});}
            streamBuilder.prepareStreaming();
        }
        double length=0;for(double value:direction){if(!Double.isFinite(value))throw new IllegalArgumentException("无效的点选方向");length+=value*value;}
        length=Math.sqrt(length);if(!Double.isFinite(length)||length<1e-12||!Double.isFinite(maximum)||maximum<=0)throw new IllegalArgumentException("无效的点选距离");
        double[] dir={direction[0]/length,direction[1]/length,direction[2]/length};
        record Candidate(StreamMeshExporter.Entry entry,double enter){}
        var candidates=new ArrayList<Candidate>();
        for(var entry:streamIndex.sections()){
            double enter=rayBox(entry.bounds(),origin,dir,maximum);
            if(enter!=Double.POSITIVE_INFINITY)candidates.add(new Candidate(entry,enter));
        }
        candidates.sort(java.util.Comparator.comparingDouble(Candidate::enter));
        double mask=Double.POSITIVE_INFINITY;
        for(var candidate:candidates)if(candidate.entry().levels().get(0).stream().anyMatch(p->p.layer()==5)) {
            mask=Math.min(mask,streamPicker(candidate.entry().position()).maskDistance(origin,dir,maximum));
        }
        ScenePicker.Hit best=null;
        for(var candidate:candidates) {
            if(best!=null&&candidate.enter()>best.distance())break;
            var hit=streamPicker(candidate.entry().position()).pick(origin,dir,best==null?maximum:best.distance(),mask);if(hit!=null)best=hit;
        }
        if(this.inspector==null)this.inspector=new BlockInspector(schematic,resources);
        return this.inspector.inspect(best);
    }
    private static double rayBox(float[] bounds,double[] origin,double[] direction,double maximum) {
        double near=0,far=maximum;
        for(int axis=0;axis<3;axis++) {
            if(!Double.isFinite(origin[axis]))throw new IllegalArgumentException("无效的点选坐标");
            if(Math.abs(direction[axis])<1e-12){if(origin[axis]<bounds[axis]||origin[axis]>bounds[axis+3])return Double.POSITIVE_INFINITY;continue;}
            double a=(bounds[axis]-origin[axis])/direction[axis],b=(bounds[axis+3]-origin[axis])/direction[axis];near=Math.max(near,Math.min(a,b));far=Math.min(far,Math.max(a,b));
            if(near>far)return Double.POSITIVE_INFINITY;
        }
        return near;
    }

    public synchronized Map<String,Object> skinSettings() {
        return Map.of("online",io.github.litematicrender.render.skin.SkinResolver.onlineEnabled(this.home));
    }
    public synchronized Map<String,Object> setSkinOnline(boolean online) throws IOException {
        io.github.litematicrender.render.skin.SkinResolver.setOnline(this.home,online);
        this.scene = null; this.sceneKey = null;
        return skinSettings();
    }
    public synchronized Map<String,Object> importSkin(String identity, Path file) throws IOException {
        io.github.litematicrender.render.skin.SkinResolver.importLocal(this.home,identity,file);
        this.scene = null; this.sceneKey = null;
        return Map.of("imported",true);
    }


    public Path defaultPackRoot() throws java.io.IOException {
        return io.github.litematicrender.resource.GameResources.clientJar(home);
    }

    /** 实例客户端为基础资源，用户导入的资源按列表顺序叠加。 */
    public Map<String, Object> loadResources(Path packRoot, List<String> imports) throws Exception {
        cancelPreview();
        synchronized(this) {
        long resourceStart=System.nanoTime(),resourceStep=resourceStart;
        Map<String,Object> timings=new LinkedHashMap<>();
        List<Path> user = imports == null ? List.of() : imports.stream().map(Path::of).toList();
        String fingerprint = CacheFingerprint.resources(packRoot, user);
        timings.put("fingerprintMillis",(System.nanoTime()-resourceStep)/1e6);resourceStep=System.nanoTime();
        boolean same = this.resources != null && packRoot.equals(this.loadedPackRoot)
            && user.equals(this.loadedUserPacks) && fingerprint.equals(this.loadedResourceFingerprint);
        if (same) {
            Map<String, Object> hit = new LinkedHashMap<>();
            hit.put("blockKinds", this.registry.blockCount());
            hit.put("sprites", this.atlas.spriteCount());
            hit.put("atlasWidth", this.atlas.stitched.width);
            hit.put("atlasHeight", this.atlas.stitched.height);
            hit.put("importedPacks", this.loadedUserPackNames);
            hit.put("cached", true);
            hit.put("timings",timings);
            return hit;
        }
        if (editsDirty) throw new IllegalStateException("请先保存投影修改");
        ResourceManager res = new ResourceManager(packRoot);
        try {
            List<String> userNames = new ArrayList<>();
            for (Path p : user) {
                res.importPackUnchecked(p);
                userNames.add(p.getFileName().toString());
            }
            timings.put("packMillis",(System.nanoTime()-resourceStep)/1e6);resourceStep=System.nanoTime();
            BlockRegistry reg = BlockRegistry.load(res);
            timings.put("registryMillis",(System.nanoTime()-resourceStep)/1e6);resourceStep=System.nanoTime();
            if(rendererFingerprint==null)rendererFingerprint=CacheFingerprint.tree(home.resolve("bin"));
            String imageKey=CacheFingerprint.parts("resource-images-v2",rendererFingerprint,fingerprint);
            var images=io.github.litematicrender.render.ResourceImageCache.load(home,imageKey,res);
            Colormaps cm=images.colors();SpriteAtlas at=images.atlas();
            timings.put("imageMillis",(System.nanoTime()-resourceStep)/1e6);
            ModelBaker nextBaker = new ModelBaker(res, reg);
            closeResources();
            this.resources = res;
            this.registry = reg;
            this.colormaps = cm;
            this.atlas = at;
            this.baker = nextBaker;
            this.loadedPackRoot = packRoot;
            this.loadedUserPacks = user;
            this.loadedUserPackNames = userNames;
            this.loadedResourceFingerprint=fingerprint;

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("blockKinds", reg.blockCount());
            out.put("sprites", at.spriteCount());
            out.put("atlasWidth", at.stitched.width);
            out.put("atlasHeight", at.stitched.height);
            out.put("importedPacks", userNames);
            out.put("cached", false);
            out.put("imageCacheHit",images.hit());
            timings.put("totalMillis",(System.nanoTime()-resourceStart)/1e6);out.put("timings",timings);
            return out;
        } finally {
            if (this.resources != res) res.close();
        }
        }
    }


    public Map<String, Object> loadResources(Path packRoot) throws Exception {
        return loadResources(packRoot, List.of());
    }


    public Map<String, Object> open(Path file) throws Exception {
        cancelPreview();
        synchronized(this) {
        ensureResources();
        selectedScene=null;selectedSceneKey=null;
        if(edits!=null&&!file.toAbsolutePath().normalize().equals(editWorkingPath)){edits=null;editWorkingPath=null;editsDirty=false;editBaseBuilder=null;this.schematic=null;}
        LitematicaSchematic schem = loadSchematic(file);
        return schematicSummary(file, schem);
        }
    }

    /** 更新跨版本方块映射策略；若当前已打开投影则立即重解析调色板并清除旧网格缓存。 */
    public synchronized Map<String, Object> setVersionMapping(Map<String, Object> request) throws Exception {
        String defaultAction = io.github.litematicrender.util.MiniJson.asString(request.get("defaultAction"), io.github.litematicrender.world.VersionCompatibility.ACTION_REMAP);
        var rules = new LinkedHashMap<String, String>();
        var rawRules = io.github.litematicrender.util.MiniJson.asObject(request.get("ruleActions"));
        if (rawRules != null) {
            for (var e : rawRules.entrySet()) {
                if (e.getValue() instanceof String val) rules.put(e.getKey(), val);
            }
        }
        int targetDv = io.github.litematicrender.util.MiniJson.asInt(request.get("targetDataVersion"), 0);
        String targetLabel = io.github.litematicrender.util.MiniJson.asString(request.get("targetVersionLabel"), "");
        var targetBlocks = new java.util.HashSet<String>();
        var rawBlocks = io.github.litematicrender.util.MiniJson.asArray(request.get("targetBlockIds"));
        if (rawBlocks != null) {
            for (Object item : rawBlocks) {
                if (item instanceof String id) targetBlocks.add(id);
            }
        }
        var nextConfig = new io.github.litematicrender.world.VersionCompatibility.Config(
            defaultAction, rules, targetDv, targetLabel, targetBlocks
        );
        boolean changed = !nextConfig.fingerprint().equals(this.versionConfig.fingerprint())
            || targetBlocks.size() != this.versionConfig.targetBlockIds.size()
            || !targetBlocks.equals(this.versionConfig.targetBlockIds);
        this.versionConfig = nextConfig;
        if (this.schematic != null && this.registry != null) {
            if (changed || !this.versionConfig.fingerprint().equals(this.materializedMappingFingerprint)) {
                cancelPreview();
                clearStream();
                this.scene = null; this.sceneKey = null; this.sceneBuilder = null;
                this.selectedScene = null; this.selectedSceneKey = null;
                this.picker = null; this.pickedScene = null;
                this.inspector = null; this.materialKey = null;
                this.schematic.rematerialize(this.registry, this.versionConfig);
                this.materializedMappingFingerprint = this.versionConfig.fingerprint();
            }
            return schematicSummary(this.schematicPath, this.schematic);
        }
        return Map.of("updated", true, "fingerprint", this.versionConfig.fingerprint());
    }

    private static String encodePreviewThumbnail(int[] pixels) {
        if (pixels == null || pixels.length == 0) return "";
        int dim = (int) Math.round(Math.sqrt(pixels.length));
        if (dim <= 0 || dim * dim != pixels.length || dim > 512) return "";
        try {
            var img = new java.awt.image.BufferedImage(dim, dim, java.awt.image.BufferedImage.TYPE_INT_ARGB);
            img.setRGB(0, 0, dim, dim, pixels, 0, dim);
            var baos = new java.io.ByteArrayOutputStream();
            javax.imageio.ImageIO.write(img, "png", baos);
            return "data:image/png;base64," + java.util.Base64.getEncoder().encodeToString(baos.toByteArray());
        } catch (Exception ignored) {
            return "";
        }
    }

    private Map<String, Object> schematicSummary(Path file, LitematicaSchematic schem) {
        LitematicaSchematic.Metadata md = schem.metadata();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("path", file.toAbsolutePath().toString());
        out.put("fileName", file.getFileName() != null ? file.getFileName().toString() : "");
        try {
            out.put("fileSizeBytes", Files.isRegularFile(file) ? Files.size(file) : 0L);
        } catch (Exception ignored) {
            out.put("fileSizeBytes", 0L);
        }
        out.put("name", md.name);
        out.put("author", md.author);
        out.put("description", md.description);
        out.put("regionCount", md.regionCount > 0 ? md.regionCount : schem.regions().size());
        out.put("totalBlocks", md.totalBlocks);
        out.put("totalVolume", md.totalVolume);
        out.put("timeCreated", md.timeCreated);
        out.put("timeModified", md.timeModified);
        Vec3i size = md.enclosingSize;
        out.put("size", Map.of("x", size.x(), "y", size.y(), "z", size.z()));
        out.put("schematicVersion", schem.version > 0 ? schem.version : md.schematicVersion);
        out.put("subVersion", schem.subVersion);
        out.put("sourceFormat", schem.sourceFormat != null ? schem.sourceFormat : "");
        out.put("minecraftDataVersion", schem.minecraftDataVersion > 0 ? schem.minecraftDataVersion : md.minecraftDataVersion);
        String previewDataUrl = encodePreviewThumbnail(md.previewImageData);
        out.put("hasPreviewImage", !previewDataUrl.isEmpty() || (md.previewImageData != null && md.previewImageData.length > 0));
        if (!previewDataUrl.isEmpty()) out.put("previewImageDataUrl", previewDataUrl);
        out.put("versionCompatibility", io.github.litematicrender.world.VersionCompatibility.analyze(schem, this.versionConfig, this.resources));

        int totalEntities = 0;
        int totalBlockEntities = 0;
        int paletteEntries = 0;
        var uniqueBlockIds = new java.util.HashSet<String>();
        java.util.List<Map<String, Object>> regions = new java.util.ArrayList<>();
        for (var e : schem.regions().entrySet()) {
            var r = e.getValue();
            totalEntities += r.entities.size();
            totalBlockEntities += r.blockEntities.size();
            paletteEntries += r.blocks != null ? r.blocks.palette.length : r.storedPalette.size();
            if (r.storedPalette != null) {
                for (var entry : r.storedPalette) {
                    if (!"minecraft:air".equals(entry.blockId()) && !"minecraft:cave_air".equals(entry.blockId()) && !"minecraft:void_air".equals(entry.blockId())) {
                        uniqueBlockIds.add(entry.blockId());
                    }
                }
            }
            Map<String, Object> rm = new LinkedHashMap<>();
            rm.put("name", e.getKey());
            rm.put("size", Map.of("x", r.blocks.sizeX, "y", r.blocks.sizeY, "z", r.blocks.sizeZ));
            rm.put("position", Map.of("x", r.position.x(), "y", r.position.y(), "z", r.position.z()));
            rm.put("paletteSize", r.blocks.palette.length);
            rm.put("blockEntities", r.blockEntities.size());
            rm.put("entities", r.entities.size());
            regions.add(rm);
        }
        out.put("entityCount", totalEntities);
        out.put("blockEntityCount", totalBlockEntities);
        out.put("pendingBlockTickCount", schem.pendingBlockTickCount);
        out.put("pendingFluidTickCount", schem.pendingFluidTickCount);
        out.put("pendingTickCount", schem.pendingBlockTickCount + schem.pendingFluidTickCount);
        out.put("uniqueBlockCount", uniqueBlockIds.size());
        out.put("paletteEntryCount", paletteEntries);
        out.put("regions", regions);
        return out;
    }


    public Map<String, Object> render(Path outPng, RenderSettings settings, boolean reportDiagnostics)
            throws Exception {
        return render(outPng, settings, reportDiagnostics, (stage, completed, total) -> {});
    }

    public Map<String, Object> render(Path outPng, RenderSettings settings, boolean reportDiagnostics,
                                      GifWriter.Progress progress) throws Exception {
        cancelPreview();
        synchronized(this) {
        ensureResources();
        if (this.schematic == null) {
            throw new IllegalStateException("no schematic open; call open first");
        }
        this.cancelled.set(false);
        settings.cancelSignal = this::isRenderAborted;
        RenderDiagnostics.reset();
        try {
        long t0 = System.currentTimeMillis();
        if (progress != null) progress.update("building", 0, 1);
        SceneMesh mesh = sceneMesh(settings.realLighting,settings.lightingEnabled);
        settings.selectionMesh=selectionScene(settings);

        RenderSettings effective = settings.interactiveMaxEdge > 0
            ? SchematicRenderer.interactiveScale(settings, settings.interactiveMaxEdge)
            : settings;
        long[] timings = {0, 0};
        GifWriter.Progress timedProgress = (stage, completed, total) -> {
            if ("encoding".equals(stage) && timings[0] == 0) timings[0] = System.currentTimeMillis();
            if (progress != null) progress.update(stage, completed, total);
        };
        int[] outSize = SchematicRenderer.renderToPng(mesh, this.atlas, effective, outPng, timedProgress);
        long t2 = System.currentTimeMillis();
        long encStart = timings[0] != 0 ? timings[0] : t2;

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("path", outPng.toAbsolutePath().toString());
        out.put("width", outSize[0]);
        out.put("height", outSize[1]);
        out.put("lossless", effective.lossless);
        out.put("renderMillis", encStart - t0);
        out.put("sceneCached", this.sceneFromMesh);
        out.put("encodeMillis", Math.max(0, t2 - encStart));
        if (reportDiagnostics) {
            Map<String, Long> diag = RenderDiagnostics.snapshot();
            if (!diag.isEmpty()) out.put("unresolved", diag);
        }
        return out;
        }finally{settings.cancelSignal=null;if(streamIndex!=null){scene=null;sceneKey=null;pickedScene=null;picker=null;}}
        }
    }

    /** 场景缓存覆盖全部烘焙输入，相机参数不参与缓存键。 */
    private SceneMesh sceneMesh() { return sceneMesh(this.sceneRealLighting,this.sceneLightingEnabled); }

    private SceneMesh sceneMesh(boolean realLighting) { return sceneMesh(realLighting,true); }

    private SceneMesh sceneMesh(boolean realLighting,boolean lightingEnabled) {
        return sceneMesh(realLighting,lightingEnabled,stage->{});
    }
    private SceneMesh sceneMesh(boolean realLighting,boolean lightingEnabled,java.util.function.Consumer<String> progress) {
        SceneBuilder preparedBuilder=streamBuilder!=null&&streamRealLighting==realLighting&&streamLightingEnabled==lightingEnabled?streamBuilder:null;
        this.sceneLightingEnabled=lightingEnabled;
        this.sceneRealLighting=realLighting;
        String key = this.schematicDigest + "|" + this.editRevision + "|" + this.loadedResourceFingerprint
            + "|" + System.identityHashCode(this.baker) + "|" + this.versionConfig.fingerprint() + "|" + realLighting + "|" + lightingEnabled;
        if (this.scene != null && key.equals(this.sceneKey)) {
            this.sceneFromMesh = true;
            progress.accept("cached");
            return this.scene;
        }
        SceneBuilder builder = preparedBuilder!=null?preparedBuilder:new SceneBuilder(this.registry, this.baker, this.colormaps, this.atlas).realLighting(realLighting).lightingEnabled(lightingEnabled);
        if(preparedBuilder==null&&streamIndex!=null&&streamSkins!=null)builder.skinSnapshot(streamSkins);
        this.pickedScene=null;this.picker=null;this.inspector=null;
        if(preparedBuilder==null)for (var e : this.schematic.regions().entrySet()) {
            var r = e.getValue();
            var origin=r.blockOrigin();builder.addRegion(r, new int[]{origin.x(),origin.y(),origin.z()});
        }
        builder.preparationProgress(progress);
        try{this.scene = builder.build();}finally{builder.preparationProgress(stage->{});}
        this.sceneBuilder=builder;
        this.sceneKey = key;
        this.sceneFromMesh = false;
        return this.scene;
    }

    private SceneMesh selectionScene(RenderSettings settings){
        if(settings.selectionMin==null){selectedScene=null;selectedSceneKey=null;return null;}
        if(streamIndex!=null&&streamBuilder==null&&streamRealLighting==settings.realLighting&&streamLightingEnabled==settings.lightingEnabled){
            streamBuilder=new SceneBuilder(registry,baker,colormaps,atlas).realLighting(streamRealLighting).lightingEnabled(streamLightingEnabled);
            if(streamSkins!=null)streamBuilder.skinSnapshot(streamSkins);
            for(var region:schematic.regions().values()){var p=region.blockOrigin();streamBuilder.addRegion(region,new int[]{p.x(),p.y(),p.z()});}
            streamBuilder.prepareStreaming();
        }
        SceneBuilder source=streamBuilder!=null&&streamRealLighting==settings.realLighting&&streamLightingEnabled==settings.lightingEnabled?streamBuilder:null;
        if(source==null){sceneMesh(settings.realLighting,settings.lightingEnabled);source=sceneBuilder;}
        String key=schematicDigest+"|"+System.identityHashCode(source)+"|"+java.util.Arrays.toString(settings.selectionMin)+"|"+java.util.Arrays.toString(settings.selectionMax);
        if(!key.equals(selectedSceneKey)){selectedScene=null;selectedScene=source.buildSelection(settings.selectionMin,settings.selectionMax);selectedSceneKey=key;}
        return selectedScene;
    }
    public synchronized Map<String,Object> exportSelectionScene(Path atlasOut,Path meshOut,RenderSettings settings)throws Exception{
        ensureResources();if(schematic==null)throw new IllegalStateException("请先打开投影");if(settings.selectionMin==null)throw new IllegalArgumentException("请选择渲染范围");
        long start=System.currentTimeMillis();SceneMesh mesh=selectionScene(settings);atlas.rebakeAtTick(0);atlas.stitched.writePng(atlasOut);int vertices=MeshExporter.write(mesh,atlas,meshOut);
        return Map.of("atlas",atlasOut.toAbsolutePath().toString(),"mesh",meshOut.toAbsolutePath().toString(),"meshFormat","LMESH4","quads",mesh.quadCount,"vertices",vertices,"exportMillis",System.currentTimeMillis()-start);
    }


    public synchronized long renderStamp(Path outPng, RenderSettings settings) throws Exception {
        return ((Number) render(outPng, settings, false).get("renderMillis")).longValue();
    }

    /** 导出 WebGL 场景时统一完成模型、光照、材质分层和半透明细分。 */
    public Map<String, Object> exportScene(Path atlasOut, Path meshOut) throws Exception {
        return exportScene(atlasOut,meshOut,false);
    }

    public Map<String, Object> exportScene(Path atlasOut, Path meshOut, boolean force) throws Exception {
        return exportScene(atlasOut,meshOut,force,false);
    }

    public Map<String, Object> exportScene(Path atlasOut, Path meshOut, boolean force, boolean realLighting) throws Exception {
        return exportScene(atlasOut,meshOut,force,realLighting,true);
    }
    public Map<String,Object> exportScene(Path atlasOut,Path meshOut,boolean force,boolean realLighting,boolean lightingEnabled)throws Exception {
        return exportScene(atlasOut,meshOut,force,realLighting,lightingEnabled,stage->{});
    }
    public Map<String,Object> exportScene(Path atlasOut,Path meshOut,boolean force,boolean realLighting,boolean lightingEnabled,java.util.function.Consumer<String> progress)throws Exception {
        cancelPreview();
        synchronized(this) {
        clearStream();
        progress.accept("resources");
        ensureResources();
        if (this.schematic == null) {
            throw new IllegalStateException("no schematic open; call open first");
        }
        if(force){this.scene=null;this.sceneKey=null;}
        long buildStart=System.currentTimeMillis();
        SceneMesh mesh = sceneMesh(realLighting,lightingEnabled,progress);
        long t0 = System.currentTimeMillis();
        progress.accept("textures");
        this.atlas.stitched.writePng(atlasOut);
        progress.accept("encoding");
        int vertices = MeshExporter.write(mesh, this.atlas, meshOut);
        long t1 = System.currentTimeMillis();

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("atlas", atlasOut.toAbsolutePath().toString());
        out.put("mesh", meshOut.toAbsolutePath().toString());
        out.put("atlasWidth", this.atlas.stitched.width);
        out.put("atlasHeight", this.atlas.stitched.height);
        out.put("vertices", vertices);
        out.put("skins",mesh.skinReport);
        out.put("entities",mesh.entityReport);
        out.put("quads", vertices / 4);
        out.put("exportMillis", t1 - t0);
        out.put("sceneBuildMillis",t0-buildStart);
        out.put("sceneCached",this.sceneFromMesh);
        out.put("realLighting",realLighting);
        out.put("meshBytes", java.nio.file.Files.size(meshOut));
        float[] b = sceneBounds(mesh);
        out.put("min", List.of(b[0], b[1], b[2]));
        out.put("max", List.of(b[3], b[4], b[5]));
        return out;
        }
    }

    /** GPU 分块路径保留压缩世界与光照，不保留完整面片对象图。 */
    public synchronized Map<String,Object> exportStreamScene(Path atlasOut,Path meshOut,boolean force,boolean realLighting)throws Exception {
        return exportStreamScene(atlasOut,meshOut,force,realLighting,true);
    }
    public synchronized Map<String,Object> exportStreamScene(Path atlasOut,Path meshOut,boolean force,boolean realLighting,boolean lightingEnabled)throws Exception {
        return exportStreamScene(atlasOut,meshOut,force,realLighting,lightingEnabled,null,null,null);
    }
    private Map<String,Object> exportStreamScene(Path atlasOut,Path meshOut,boolean force,boolean realLighting,boolean lightingEnabled,io.github.litematicrender.render.skin.SkinResolver snapshot,io.github.litematicrender.render.scene.OverviewMesh overview,StreamMeshExporter.Progress progress)throws Exception {
        ensureResources();if(schematic==null)throw new IllegalStateException("请先打开投影");
        String key=schematicPath+"|"+schematicStamp+"|"+System.identityHashCode(baker)+"|"+realLighting+"|"+lightingEnabled+"|"+meshOut.toAbsolutePath().normalize();
        boolean cached=!force&&key.equals(streamKey)&&streamIndex!=null&&Files.isRegularFile(meshOut);
        long begin=System.currentTimeMillis();
        if(!cached) {
            scene=null;sceneKey=null;sceneBuilder=null;selectedScene=null;selectedSceneKey=null;picker=null;pickedScene=null;clearStream();
            var builder=new SceneBuilder(registry,baker,colormaps,atlas).realLighting(realLighting).lightingEnabled(lightingEnabled).overview(overview);
            if(snapshot!=null)builder.skinSnapshot(snapshot);
            if(progress!=null)builder.preparationProgress(progress::stage);
            for(var region:schematic.regions().values()){var origin=region.blockOrigin();builder.addRegion(region,new int[]{origin.x(),origin.y(),origin.z()});}
            var index=StreamMeshExporter.write(builder,atlas,meshOut,progress);
            streamBuilder=builder;streamIndex=index;streamKey=key;streamRealLighting=realLighting;sceneRealLighting=realLighting;streamLightingEnabled=lightingEnabled;sceneLightingEnabled=lightingEnabled;streamSkins=snapshot;
        }
        if(progress==null)atlas.stitched.writePng(atlasOut);var index=streamIndex;
        Map<String,Object> result=new LinkedHashMap<>();
        result.put("atlas",atlasOut.toAbsolutePath().toString());result.put("mesh",meshOut.toAbsolutePath().toString());result.put("meshFormat","LMESH7");
        result.put("atlasWidth",atlas.stitched.width);result.put("atlasHeight",atlas.stitched.height);result.put("quads",index.quads());result.put("vertices",index.quads()*4);
        result.put("skins",index.skins());result.put("entities",index.entities());result.put("sceneCached",cached);result.put("realLighting",realLighting);
        result.put("exportMillis",System.currentTimeMillis()-begin);result.put("sceneBuildMillis",System.currentTimeMillis()-begin);result.put("meshBytes",index.bytes());
        result.put("sections",index.sections().size());result.put("lodLevels",4);result.put("vertexBytes",20);result.put("maximumSectionQuads",index.maximumSectionQuads());result.put("fullMeshResident",false);result.put("coarseOverview",overview!=null);
        var b=index.bounds();result.put("min",List.of(b[0],b[1],b[2]));result.put("max",List.of(b[3],b[4],b[5]));return result;
    }
    private void clearStream(){streamBuilder=null;streamIndex=null;streamKey=null;streamSkins=null;streamPickCache.clear();if(diskCache!=null)diskCache.protect(null);}
    private SceneCache diskCache()throws java.io.IOException {if(diskCache==null){diskCache=new SceneCache(home);rendererFingerprint=CacheFingerprint.tree(home.resolve("bin"));}return diskCache;}
    private io.github.litematicrender.render.skin.SkinResolver preparedSkins() {
        var snapshot=new io.github.litematicrender.render.skin.SkinResolver(home);var heads=new java.util.ArrayList<io.github.litematicrender.nbt.NbtCompound>();
        for(var region:schematic.regions().values()) {
            if(java.util.Arrays.stream(region.blocks.palette).noneMatch(s->s!=null&&(s.blockId.equals("minecraft:player_head")||s.blockId.equals("minecraft:player_wall_head"))))continue;
            region.blocks.forEachNonAir((x,y,z,state)->{if(state.blockId.equals("minecraft:player_head")||state.blockId.equals("minecraft:player_wall_head"))heads.add(region.blockEntities.get(LitematicaSchematic.pack(x,y,z)));});
        }
        snapshot.prepare(heads);return snapshot;
    }
    @SuppressWarnings("unchecked")
    public synchronized Map<String,Object> exportCachedStreamScene(boolean force,boolean realLighting,boolean lightingEnabled)throws Exception {
        return exportCachedStreamScene(force,realLighting,lightingEnabled,null,null);
    }
    @SuppressWarnings("unchecked")
    private Map<String,Object> exportCachedStreamScene(boolean force,boolean realLighting,boolean lightingEnabled,BeforeBuild beforeBuild,PreviewJob liveJob)throws Exception {
        ensureResources();if(schematic==null)throw new IllegalStateException("请先打开投影");long begin=System.currentTimeMillis();var cache=diskCache();var snapshot=preparedSkins();
        String key=CacheFingerprint.parts("scene-cache-lmesh6-v1",rendererFingerprint,schematicDigest,loadedResourceFingerprint,versionConfig.fingerprint(),Boolean.toString(realLighting),Boolean.toString(lightingEnabled),snapshot.contentFingerprint());
        clearStream();SceneCache.Entry entry=force?null:cache.load(key);
        if(entry!=null) {
            try {
                var metadata=entry.result();var index=io.github.litematicrender.render.StreamMeshIndex.read(Path.of((String)metadata.get("mesh")),snapshot.summary(),(Map<String,Object>)metadata.get("entities"));
                streamIndex=index;streamSkins=snapshot;streamRealLighting=realLighting;sceneRealLighting=realLighting;streamLightingEnabled=lightingEnabled;sceneLightingEnabled=lightingEnabled;scene=null;sceneKey=null;picker=null;pickedScene=null;cache.protect(entry.directory());
                metadata.put("skins",snapshot.summary());metadata.put("sceneBuildMillis",0);metadata.put("meshBuildCount",0);metadata.put("exportMillis",System.currentTimeMillis()-begin);metadata.put("cacheValidationMillis",System.currentTimeMillis()-begin);metadata.put("cacheStored",true);return metadata;
            }catch(Exception damaged){cache.discard(entry.directory());entry=null;}
        }
        var overview=beforeBuild!=null?beforeBuild.run():new io.github.litematicrender.render.scene.OverviewMesh(schematic,baker,colormaps,atlas);
        if(Thread.currentThread().isInterrupted())throw new java.util.concurrent.CancellationException();
        Path work=cache.begin();boolean success=false;
        try {
            Path atlasFile=liveJob==null?work.resolve("atlas.png"):liveJob.directory.resolve("detail-atlas.png"),meshFile=liveJob==null?work.resolve("mesh.lmesh"):liveJob.directory.resolve("detail.lmesh");
            StreamMeshExporter.Progress progress=liveJob==null?null:new StreamMeshExporter.Progress(){
                public void stage(String stage){liveJob.stage=stage;emitPreviewEvent(liveJob);}
                public void prepared(List<io.github.litematicrender.render.scene.SectionVisibility.Position> positions,long committed)throws IOException{
                    if(liveJob.cancelled)throw new java.io.InterruptedIOException("预览已取消");atlas.stitched.writePng(atlasFile);liveJob.total=positions.size();liveJob.committedBytes=committed;
                    var b=overview.bounds();liveJob.live=Map.of("atlas",atlasFile.toString(),"mesh",meshFile.toString(),"meshFormat","LMESH7","committedBytes",committed,"sections",positions.size(),"min",List.of(b[0],b[1],b[2]),"max",List.of(b[3],b[4],b[5]),"skins",snapshot.summary());liveJob.stage="details-building";emitPreviewEvent(liveJob);
                }
                public void section(StreamMeshExporter.Entry entry,long committed,int completed)throws IOException{
                    if(liveJob.cancelled)throw new java.io.InterruptedIOException("预览已取消");int count;synchronized(liveJob){liveJob.entries.add(entry);liveJob.committedBytes=committed;count=liveJob.entries.size();}
                    if(count==1||count==liveJob.total||count-liveJob.lastNotifiedPublished>=16)emitPreviewEvent(liveJob);
                }
                public long viewRevision(){return liveJob.viewRevision;}
                public void prioritize(List<io.github.litematicrender.render.scene.SectionVisibility.Position> pending){var view=liveJob.view;if(view!=null)view.sort(pending);}
            };
            var metadata=exportStreamScene(atlasFile,meshFile,true,realLighting,lightingEnabled,snapshot,overview,progress);
            if(liveJob!=null){linkOrCopy(atlasFile,work.resolve("atlas.png"));linkOrCopy(meshFile,work.resolve("mesh.lmesh"));}
            if(!CacheFingerprint.file(schematicPath).equals(schematicDigest)||!CacheFingerprint.resources(loadedPackRoot,loadedUserPacks).equals(loadedResourceFingerprint))throw new java.io.IOException("投影或材质包在准备期间发生变化，请重新打开。");
            metadata.put("meshBuildCount",1);entry=cache.publish(key,work,metadata);success=true;
            var result=entry.result();result.put("meshBuildCount",1);result.put("diskCacheHit",false);result.put("exportMillis",System.currentTimeMillis()-begin);return result;
        }finally{if(!success)cache.discard(work);}
    }
    private static void linkOrCopy(Path source,Path target)throws IOException{try{Files.createLink(target,source);}catch(IOException|UnsupportedOperationException failure){Files.copy(source,target,java.nio.file.StandardCopyOption.REPLACE_EXISTING);}}
    public synchronized Map<String,Object> sceneCacheStats()throws java.io.IOException{var stats=new LinkedHashMap<String,Object>(diskCache().stats());Path root=home.resolve("cache/previews");long bytes=0;if(Files.isDirectory(root))try(var files=Files.walk(root)){for(Path file:files.filter(Files::isRegularFile).toList())bytes+=Files.size(file);}stats.put("overviewTemporaryBytes",bytes);return stats;}
    public synchronized Map<String,Object> configureSceneCache(long megabytes,boolean clear)throws java.io.IOException{return diskCache().configure(megabytes,clear);}

    /** 状态查询和取消不获取后台构建持有的渲染锁。 */
    public Map<String,Object> beginPreview(boolean force,boolean realLighting,boolean lightingEnabled) {
        cancelPreview();var job=new PreviewJob();previewJob=job;
        job.thread=Thread.ofPlatform().name("preview-"+job.id).daemon(true).unstarted(()->{
            try {synchronized(this){
                if(job.cancelled)throw new java.util.concurrent.CancellationException();
                var result=exportCachedStreamScene(force,realLighting,lightingEnabled,()->{
                    if(job.cancelled)throw new java.util.concurrent.CancellationException();job.stage="overview-building";long started=System.currentTimeMillis();
                    Path root=home.resolve("cache/previews");Files.createDirectories(root);if(!root.toRealPath().startsWith(home.toRealPath()))throw new IOException("临时总览路径不在软件目录内");prunePreviews(root);job.directory=Files.createTempDirectory(root,"preview-"+ProcessHandle.current().pid()+"-");
                    var overview=new io.github.litematicrender.render.scene.OverviewMesh(schematic,baker,colormaps,atlas);var colorAtlas=SpriteAtlas.overview();
                    Path mesh=job.directory.resolve("mesh.lmesh"),png=job.directory.resolve("atlas.png");var index=StreamMeshExporter.write(overview,colorAtlas,mesh);colorAtlas.stitched.writePng(png);
                    if(job.cancelled)throw new java.util.concurrent.CancellationException();var b=overview.bounds();var metadata=new LinkedHashMap<String,Object>();
                    metadata.put("atlas",png.toString());metadata.put("mesh",mesh.toString());metadata.put("meshFormat","LMESH7");metadata.put("meshBytes",index.bytes());metadata.put("quads",index.quads());metadata.put("sections",index.sections().size());metadata.put("overview",true);metadata.put("overviewStep",overview.step());metadata.put("exportMillis",System.currentTimeMillis()-started);metadata.put("min",List.of(b[0],b[1],b[2]));metadata.put("max",List.of(b[3],b[4],b[5]));
                    job.overview=Map.copyOf(metadata);job.stage="full-building";emitPreviewEvent(job);return overview;
                },job);
                if(job.cancelled)throw new java.util.concurrent.CancellationException();job.full=Map.copyOf(result);job.stage="ready";emitPreviewEvent(job);
            }}catch(Throwable error){if(job.cancelled||Thread.currentThread().isInterrupted()){job.cancelled=true;job.stage="cancelled";}else{job.error=error.getMessage()==null?error.toString():error.getMessage();job.stage="failed";}emitPreviewEvent(job);}
            finally{job.finished=true;if(job.cancelled)discardPreview(job);}
        });job.thread.start();return Map.of("id",job.id);
    }
    public void setEventSink(java.util.function.Consumer<Map<String,Object>> sink){this.eventSink=sink==null?evt->{}:sink;}
    private void emitPreviewEvent(PreviewJob job){
        int published;long committed;synchronized(job){published=job.entries.size();committed=job.committedBytes;job.lastNotifiedPublished=published;}
        job.lastNotifiedStage=job.stage;
        var evt=new LinkedHashMap<String,Object>();
        evt.put("event","previewStatus");evt.put("id",job.id);evt.put("stage",job.stage);
        evt.put("hasOverview",job.overview!=null);evt.put("hasFull",job.full!=null);evt.put("hasLive",job.live!=null);
        evt.put("error",job.error);evt.put("total",job.total);evt.put("published",published);evt.put("committedBytes",committed);
        this.eventSink.accept(evt);
    }
    private PreviewJob preview(String id){var job=previewJob;if(job==null||!job.id.equals(id)||job.cancelled)throw new IllegalStateException("预览任务已更新");return job;}
    public Map<String,Object> previewStatus(String id){return previewStatus(id,-1,null);}
    public Map<String,Object> previewStatus(String id,int after,Map<String,Object> view){
        var job=preview(id);if(view!=null){job.view=new PreviewPriority(view);job.viewRevision++;}
        var result=new LinkedHashMap<String,Object>();result.put("id",id);result.put("stage",job.stage);result.put("hasOverview",job.overview!=null);result.put("hasFull",job.full!=null);result.put("hasLive",job.live!=null);result.put("error",job.error);result.put("total",job.total);
        List<StreamMeshExporter.Entry> updates;int next,published;
        synchronized(job){published=job.entries.size();if(after>published||after< -1)throw new IllegalArgumentException("预览区块游标无效");next=after<0?0:Math.min(published,after+256);updates=after<0?List.of():List.copyOf(job.entries.subList(after,next));result.put("committedBytes",job.committedBytes);}
        result.put("published",published);result.put("next",next);result.put("sections",updates.stream().map(StreamMeshExporter::describe).toList());return result;
    }
    public Map<String,Object> previewLive(String id){var job=preview(id);if(job.live==null)throw new IllegalStateException("完整区块尚未开始发布");var result=new LinkedHashMap<>(job.live);result.put("committedBytes",job.committedBytes);return result;}
    public Map<String,Object> previewResult(String id,boolean overview){var job=preview(id);var result=overview?job.overview:job.full;if(result==null)throw new IllegalStateException("此档预览尚未就绪");return result;}
    public Map<String,Object> cancelPreview(){var job=previewJob;if(job!=null){job.cancelled=true;var thread=job.thread;if(thread!=null)thread.interrupt();if(job.finished)discardPreview(job);}return Map.of("cancelled",true);}
    private void discardPreview(PreviewJob job){Path path=job.directory;if(path==null)return;Path root=home.resolve("cache/previews").toAbsolutePath().normalize();path=path.toAbsolutePath().normalize();if(!root.equals(path.getParent())||!path.getFileName().toString().startsWith("preview-"))return;try{List<Path> paths;try(var walk=Files.walk(path)){paths=walk.sorted(java.util.Comparator.reverseOrder()).toList();}for(Path p:paths)if(!p.toRealPath().startsWith(root.toRealPath()))return;for(Path p:paths)Files.deleteIfExists(p);}catch(IOException ignored){}}
    private void prunePreviews(Path root)throws IOException{try(var files=Files.list(root)){for(Path directory:files.filter(p->p.getFileName().toString().startsWith("preview-")).toList())if(System.currentTimeMillis()-Files.getLastModifiedTime(directory).toMillis()>24L*60*60*1000){var expired=new PreviewJob();expired.directory=directory;discardPreview(expired);}}}


    private static float[] sceneBounds(SceneMesh mesh) {
        float minX = Float.MAX_VALUE, minY = Float.MAX_VALUE, minZ = Float.MAX_VALUE;
        float maxX = -Float.MAX_VALUE, maxY = -Float.MAX_VALUE, maxZ = -Float.MAX_VALUE;
        for (List<SceneMesh.MeshQuad> layer : List.of(mesh.solid, mesh.cutout,
                mesh.portalSorted, mesh.fluidSorted, mesh.translucentSorted)) {
            for (SceneMesh.MeshQuad q : layer) {
                if(q.decorativeEffect())continue;
                minX = Math.min(minX, Math.min(Math.min(q.x0, q.x1), Math.min(q.x2, q.x3)));
                maxX = Math.max(maxX, Math.max(Math.max(q.x0, q.x1), Math.max(q.x2, q.x3)));
                minY = Math.min(minY, Math.min(Math.min(q.y0, q.y1), Math.min(q.y2, q.y3)));
                maxY = Math.max(maxY, Math.max(Math.max(q.y0, q.y1), Math.max(q.y2, q.y3)));
                minZ = Math.min(minZ, Math.min(Math.min(q.z0, q.z1), Math.min(q.z2, q.z3)));
                maxZ = Math.max(maxZ, Math.max(Math.max(q.z0, q.z1), Math.max(q.z2, q.z3)));
            }
        }
        return new float[]{minX, minY, minZ, maxX, maxY, maxZ};
    }


    public Map<String, Object> renderAnimation(Path outGif, RenderSettings settings,
                                                            int ticks, int delayCs) throws Exception {
        return renderAnimation(outGif,settings,ticks,delayCs,(stage,completed,total)->{});
    }

    public Map<String,Object> renderAnimation(Path outGif,RenderSettings settings,int ticks,int delayCs,GifWriter.Progress progress)throws Exception {
        cancelPreview();
        synchronized(this) {
        ensureResources();
        if (this.schematic == null) {
            throw new IllegalStateException("no schematic open; call open first");
        }
        if (settings.lossless || settings.width < 1 || settings.height < 1
                || settings.width > RenderSettings.MAX_GIF_EDGE || settings.height > RenderSettings.MAX_GIF_EDGE) {
            throw new IllegalArgumentException("GIF 动画最大支持 " + RenderSettings.MAX_GIF_EDGE + " × " + RenderSettings.MAX_GIF_EDGE);
        }
        this.cancelled.set(false);
        settings.cancelSignal = this::isRenderAborted;
        RenderDiagnostics.reset();
        try {
        long t0 = System.currentTimeMillis();
        progress.update("building",0,Math.max(2,Math.min(RenderSettings.MAX_ANIMATION_FRAMES,ticks)));
        SceneMesh mesh=sceneMesh(settings.realLighting,settings.lightingEnabled);
        settings.selectionMesh=selectionScene(settings);
        long buildMillis=System.currentTimeMillis()-t0;
        int frameCount=Math.max(2,Math.min(RenderSettings.MAX_ANIMATION_FRAMES,ticks));
        var camera=SchematicRenderer.fitRotationCamera(mesh,settings);
        var cycle=this.atlas.animationCycle(mesh,frameCount);
        long[] renderingNanos={0};
        GifWriter.writeFrames(outGif,frameCount,delayCs,i -> {
            long renderStart=System.nanoTime();
            RenderSettings s = new RenderSettings(settings.rotationDeg+i*360f/frameCount, settings.slantDeg,
                settings.width, settings.height);
            s.transparentBackground = settings.transparentBackground;
            s.backgroundColor = settings.backgroundColor;
            s.backgroundMode = settings.backgroundMode;
            s.backgroundImage = settings.backgroundImage;
            s.checkerSize = settings.checkerSize;
            s.ambientShadeScale = settings.ambientShadeScale;
            s.lightingEnabled = settings.lightingEnabled;
            s.realLighting = settings.realLighting;
            s.selectionMin=settings.selectionMin;s.selectionMax=settings.selectionMax;
            s.selectionMesh=settings.selectionMesh;
            s.animationTick = settings.animationTick + (int)(i * (long)delayCs / 5);
            s.cancelSignal = this::isRenderAborted;
            camera.rotationDeg=s.rotationDeg;
            camera.update();
            Image frame=SchematicRenderer.renderWithCamera(mesh,this.atlas,s,camera);
            renderingNanos[0]+=System.nanoTime()-renderStart;
            return frame;
        },progress);
        long t2 = System.currentTimeMillis();

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("path", outGif.toAbsolutePath().toString());
        out.put("width", settings.width);
        out.put("height", settings.height);
        out.put("frames", frameCount);
        out.put("animationPeriodTicks", cycle.complete()?cycle.frames():0);
        out.put("cameraRevolutions", 1);
        out.put("delayCentiseconds", delayCs);
        out.put("sceneBuildMillis",buildMillis);
        out.put("renderMillis", buildMillis+renderingNanos[0]/1_000_000);
        out.put("encodeMillis", Math.max(0,t2-t0-buildMillis-renderingNanos[0]/1_000_000));
        out.put("bytes", java.nio.file.Files.size(outGif));
        Map<String, Long> diag = RenderDiagnostics.snapshot();
        if (!diag.isEmpty()) out.put("unresolved", diag);
        return out;
        }finally{settings.cancelSignal=null;if(streamIndex!=null){scene=null;sceneKey=null;pickedScene=null;picker=null;}}
        }
    }

    public Map<String,Object> writeAnimatedGif(Path spool,Path outGif,int width,int height,int frames,int delayCs,GifWriter.Progress progress)throws Exception {
        this.cancelled.set(false);
        long t0=System.currentTimeMillis();
        GifWriter.writeFramesFromSpool(outGif,spool,width,height,frames,delayCs,this::isRenderAborted,progress);
        Map<String,Object> out=new LinkedHashMap<>();
        out.put("path",outGif.toAbsolutePath().toString());
        out.put("width",width);out.put("height",height);
        out.put("frames",frames);out.put("delayCentiseconds",delayCs);
        out.put("encodeMillis",System.currentTimeMillis()-t0);
        out.put("bytes",Files.size(outGif));
        return out;
    }

    private boolean isRenderAborted() {
        return this.cancelled.get() || Thread.currentThread().isInterrupted();
    }

    public void cancel() {
        this.cancelled.set(true);
    }

    public boolean isCancelled() {
        return this.cancelled.get();
    }

    // ------------------------------------------------------------------

    private void ensureResources() throws Exception {
        if (this.resources == null) {
            loadResources(defaultPackRoot());
        }
    }

    private LitematicaSchematic loadSchematic(Path file) throws Exception {
        String digest=CacheFingerprint.file(file);
        long stamp = java.nio.file.Files.getLastModifiedTime(file).toMillis()
            ^ java.nio.file.Files.size(file);
        if (this.schematic != null && digest.equals(this.schematicDigest)) {
            this.schematicPath = file;
            this.schematicStamp = stamp;
            if (!this.versionConfig.fingerprint().equals(this.materializedMappingFingerprint)) {
                this.schematic.rematerialize(this.registry, this.versionConfig);
                this.materializedMappingFingerprint = this.versionConfig.fingerprint();
                clearStream();
                scene=null;sceneKey=null;sceneBuilder=null;selectedScene=null;selectedSceneKey=null;
                picker=null;pickedScene=null;inspector=null;
            }
            return this.schematic;
        }
        LitematicaSchematic schem = LitematicaSchematic.load(file);
        clearStream();
        scene=null;sceneKey=null;sceneBuilder=null;selectedScene=null;selectedSceneKey=null;
        picker=null;pickedScene=null;inspector=null;
        schem.materialize(this.registry, this.versionConfig);
        this.materializedMappingFingerprint = this.versionConfig.fingerprint();
        this.schematic = schem;
        this.schematicPath = file;
        this.schematicStamp = stamp;
        this.schematicDigest=digest;
        return schem;
    }

    public void unloadResources() {
        cancelPreview();
        synchronized (this) {
            if (editsDirty) throw new IllegalStateException("请先保存投影修改");
            closeResources();
            edits = null;
            editWorkingPath = null;
        }
    }

    private void closeResources() {
        this.schematic = null;
        this.schematicPath = null;
        this.editBaseBuilder = null;
        this.editAtlasImage = null;
        this.materialKey = null;
        clearStream();scene=null;sceneKey=null;sceneBuilder=null;selectedScene=null;selectedSceneKey=null;
        if (this.resources != null) {
            this.resources.close();
            this.resources = null;
        }
        this.registry = null;
        this.colormaps = null;
        this.atlas = null;
        this.baker = null;
        this.pickedScene=null;this.picker=null;this.inspector=null;
        this.loadedPackRoot = null;
    }

    @Override
    public void close() {
        cancelPreview();
        synchronized(this){closeResources();}
    }
}
