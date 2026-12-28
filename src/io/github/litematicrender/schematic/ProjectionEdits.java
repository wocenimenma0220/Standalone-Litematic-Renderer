package io.github.litematicrender.schematic;

import io.github.litematicrender.nbt.*;
import io.github.litematicrender.nbt.io.NbtFileUtils;
import io.github.litematicrender.world.Vec3i;
import java.nio.file.*;
import java.util.*;

/** NBT 采用写时复制，保留未知状态、实体和未修改区域数据；支持多投影组合与批量创世神编辑。 */
public final class ProjectionEdits {
    public record Placement(String id, String name, String path, List<String> regionKeys) {}
    public record Clipboard(int[] size, Map<Vec3i, NbtCompound> blocks, Map<Vec3i, NbtCompound> tileEntities) {}
    public record Frame(NbtCompound root, Set<Vec3i> positions, boolean bulk, List<Placement> placements) {
        public Frame(NbtCompound root, Set<Vec3i> positions) { this(root, positions, false, List.of()); }
        public Frame(NbtCompound root, Set<Vec3i> positions, boolean bulk) { this(root, positions, bulk, List.of()); }
    }
    public record Checkpoint(NbtCompound root, ArrayDeque<Frame> undo, ArrayDeque<Frame> redo, Set<Vec3i> touched, boolean bulkPreview, List<Placement> placements) {}

    private NbtCompound root;
    private final LinkedHashSet<Vec3i> touched = new LinkedHashSet<>();
    private boolean bulkPreview;
    private final ArrayDeque<Frame> undo = new ArrayDeque<>(), redo = new ArrayDeque<>();
    private final List<Placement> placements = new ArrayList<>();
    private int placementSeq = 0;
    public final Path source;

    public ProjectionEdits(Path source) throws Exception {
        this.source = source;
        this.root = SchematicFormats.read(source);
        initBasePlacement();
    }

    private static String bestDisplayName(NbtCompound tag, Path file, String fallback) {
        String name = tag != null ? tag.getCompound("Metadata").map(m -> m.getStringOrDefault("Name", "")).orElse("") : "";
        if (!name.isBlank() && !"?".equals(name) && !"unnamed".equalsIgnoreCase(name.trim())) return name.trim();
        if (file != null && file.getFileName() != null) {
            String fn = file.getFileName().toString();
            int dot = fn.lastIndexOf('.');
            return dot > 0 ? fn.substring(0, dot) : fn;
        }
        return fallback;
    }

    private void initBasePlacement() {
        placements.clear();
        var regions = root.getCompound("Regions").orElse(new NbtCompound());
        var keys = new ArrayList<>(regions.getKeys());
        String baseName = bestDisplayName(root, source, "主投影");
        placements.add(new Placement("p" + (++placementSeq), baseName, source.toAbsolutePath().toString(), List.copyOf(keys)));
    }

    public Placement findPlacement(String placementId) {
        if (placementId == null) return null;
        for (var pl : placements) if (pl.id().equals(placementId)) return pl;
        return null;
    }

    public NbtCompound data() { return root; }
    public boolean requiresRebuild() { return bulkPreview || touched.size() > 2048; }
    public List<Vec3i> previewCells() {
        if (bulkPreview) return List.of();
        var cells = new LinkedHashSet<Vec3i>();
        for (var p : touched)
            for (int x = -1; x <= 1; x++)
                for (int y = -1; y <= 1; y++)
                    for (int z = -1; z <= 1; z++)
                        cells.add(new Vec3i(p.x() + x, p.y() + y, p.z() + z));
        return List.copyOf(cells);
    }
    public void clearPreview() { touched.clear(); bulkPreview = false; }

    // 每条历史记录同时保存受影响坐标，重建清空预览后，撤销仍能正确补画联动位置。
    public void squash(Checkpoint before, boolean changed) {
        if (!changed) return;
        var positions = new LinkedHashSet<Vec3i>();
        boolean bulk = false;
        for (var frame : undo) {
            bulk |= frame.bulk();
            if (!bulk) positions.addAll(frame.positions());
            if (frame.root() == before.root()) break;
        }
        undo.clear();
        undo.addAll(before.undo());
        undo.push(new Frame(before.root(), bulk ? Set.of() : Set.copyOf(positions), bulk, List.copyOf(before.placements())));
        if (undo.size() > 40) undo.removeLast();
        redo.clear();
    }

    public Checkpoint checkpoint() {
        return new Checkpoint(root, new ArrayDeque<>(undo), new ArrayDeque<>(redo), Set.copyOf(touched), bulkPreview, List.copyOf(placements));
    }

    public void restore(Checkpoint saved) {
        root = saved.root();
        undo.clear(); undo.addAll(saved.undo());
        redo.clear(); redo.addAll(saved.redo());
        touched.clear(); touched.addAll(saved.touched());
        bulkPreview = saved.bulkPreview();
        placements.clear(); placements.addAll(saved.placements());
    }

    private static NbtCompound copy(NbtCompound value) { return (NbtCompound) value.copy(); }
    private static NbtList listCopy(NbtList list) {
        var out = new NbtList();
        for (int i = 0; i < list.size(); i++) out.add(list.get(i));
        return out;
    }
    private static NbtCompound pos(int x, int y, int z) { return new NbtCompound().putInt("x", x).putInt("y", y).putInt("z", z); }
    private static PackedLongArray storage(NbtCompound region) {
        var tag = region.get("BlockStates").orElseThrow();
        return tag instanceof NbtPackedLongArray p ? p.value : PackedLongArray.wrap(((NbtScalars.NbtLongArray) tag).value);
    }
    private static int bits(int count) { return Math.max(2, 32 - Integer.numberOfLeadingZeros(Math.max(1, count - 1))); }
    private static int[] regionBox(NbtCompound region) {
        var p = SubRegion.readBlockPos(region, "Position");
        var s = SubRegion.readBlockPos(region, "Size");
        int rx0 = p.x() + Math.min(0, s.x() + 1);
        int ry0 = p.y() + Math.min(0, s.y() + 1);
        int rz0 = p.z() + Math.min(0, s.z() + 1);
        return new int[]{rx0, ry0, rz0, rx0 + Math.abs(s.x()), ry0 + Math.abs(s.y()), rz0 + Math.abs(s.z())};
    }
    private static int[] local(NbtCompound region, int[] xyz) {
        var p = SubRegion.readBlockPos(region, "Position");
        var s = SubRegion.readBlockPos(region, "Size");
        int[] size = {Math.abs(s.x()), Math.abs(s.y()), Math.abs(s.z())};
        int[] at = {xyz[0] - p.x() - Math.min(0, s.x() + 1), xyz[1] - p.y() - Math.min(0, s.y() + 1), xyz[2] - p.z() - Math.min(0, s.z() + 1)};
        for (int i = 0; i < 3; i++) if (at[i] < 0 || at[i] >= size[i]) return null;
        return at;
    }

    public NbtCompound state(int[] xyz) {
        var regions = root.getCompound("Regions").orElseThrow();
        NbtCompound found = null;
        for (String key : regions.getKeys()) {
            var region = regions.getCompound(key).orElse(null);
            if (region == null) continue;
            int[] p = local(region, xyz);
            if (p == null) continue;
            var s = SubRegion.readBlockPos(region, "Size");
            var palette = region.getList("BlockStatePalette").orElseThrow();
            long index = ((long) p[1] * Math.abs(s.z()) + p[2]) * Math.abs(s.x()) + p[0];
            int id = LitematicaSchematic.getAt(storage(region), bits(palette.size()), index);
            if (id < palette.size()) found = (NbtCompound) palette.get(id);
        }
        return found == null ? new NbtCompound().putString("Name", "minecraft:air") : found;
    }

    private static void setWords(Map<Integer, Long> changes, PackedLongArray words, int bits, long index, long value) {
        long offset = index * bits;
        int word = (int) (offset >>> 6), shift = (int) (offset & 63);
        long mask = (1L << bits) - 1;
        changes.put(word, (changes.getOrDefault(word, words.get(word)) & ~(mask << shift)) | (value << shift));
        if (shift + bits > 64) {
            int carry = 64 - shift;
            changes.put(word + 1, (changes.getOrDefault(word + 1, words.get(word + 1)) & ~(mask >>> carry)) | (value >>> carry));
        }
    }

    private static boolean isAirId(String id) {
        return "minecraft:air".equals(id) || "minecraft:cave_air".equals(id) || "minecraft:void_air".equals(id);
    }

    private static boolean air(NbtCompound state) {
        return isAirId(LitematicaSchematic.readBlockState(state).blockId());
    }

    private static long countNonAirInRegion(NbtCompound region) {
        var s = SubRegion.readBlockPos(region, "Size");
        long vol = (long) Math.abs(s.x()) * Math.abs(s.y()) * Math.abs(s.z());
        var palette = region.getList("BlockStatePalette").orElseThrow();
        boolean[] airPal = new boolean[palette.size()];
        for (int i = 0; i < palette.size(); i++) airPal[i] = air((NbtCompound) palette.get(i));
        var words = storage(region);
        int b = bits(palette.size());
        long count = 0;
        for (long i = 0; i < vol; i++) {
            int pid = LitematicaSchematic.getAt(words, b, i);
            if (pid >= 0 && pid < airPal.length && !airPal[pid]) count++;
        }
        return count;
    }

    private static void recomputeMetadata(NbtCompound next, NbtCompound regions, long blockDelta, boolean recountBlocks) {
        var metadata = copy(next.getCompoundOrDefault("Metadata", new NbtCompound()));
        int[] lo = {Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE};
        int[] hi = {Integer.MIN_VALUE, Integer.MIN_VALUE, Integer.MIN_VALUE};
        long totalVol = 0, totalBlocks = 0;
        boolean any = false;
        for (String key : regions.getKeys()) {
            var r = regions.getCompound(key).orElse(null);
            if (r == null) continue;
            int[] rb = regionBox(r);
            for (int j = 0; j < 3; j++) {
                lo[j] = Math.min(lo[j], rb[j]);
                hi[j] = Math.max(hi[j], rb[j + 3] - 1);
            }
            any = true;
            totalVol += (long) (rb[3] - rb[0]) * (rb[4] - rb[1]) * (rb[5] - rb[2]);
            if (recountBlocks) totalBlocks += countNonAirInRegion(r);
        }
        if (!any) {
            lo = new int[]{0, 0, 0};
            hi = new int[]{0, 0, 0};
        }
        if (recountBlocks) metadata.putInt("TotalBlocks", (int) Math.min(Integer.MAX_VALUE, totalBlocks));
        else metadata.putInt("TotalBlocks", (int) Math.max(0, metadata.getIntOrDefault("TotalBlocks", 0) + blockDelta));
        metadata.putString("Author", "LiteKinda")
            .putLong("TimeModified", System.currentTimeMillis())
            .putInt("RegionCount", regions.size())
            .put("EnclosingSize", pos(hi[0] - lo[0] + 1, hi[1] - lo[1] + 1, hi[2] - lo[2] + 1))
            .putInt("TotalVolume", (int) Math.min(Integer.MAX_VALUE, totalVol));
        next.put("Metadata", metadata);
    }

    // ------------------------------------------------------------------
    // Multi-schematic placement / composition management
    // ------------------------------------------------------------------

    public List<Map<String, Object>> placementsSummary() {
        var regions = root.getCompound("Regions").orElse(new NbtCompound());
        var out = new ArrayList<Map<String, Object>>();
        for (var pl : placements) {
            int[] lo = {Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE};
            int[] hi = {Integer.MIN_VALUE, Integer.MIN_VALUE, Integer.MIN_VALUE};
            var activeKeys = new ArrayList<String>();
            for (String key : pl.regionKeys()) {
                var r = regions.getCompound(key).orElse(null);
                if (r == null) continue;
                activeKeys.add(key);
                int[] rb = regionBox(r);
                for (int a = 0; a < 3; a++) {
                    lo[a] = Math.min(lo[a], rb[a]);
                    hi[a] = Math.max(hi[a], rb[a + 3]);
                }
            }
            if (activeKeys.isEmpty()) continue;
            var item = new LinkedHashMap<String, Object>();
            item.put("id", pl.id());
            item.put("name", pl.name());
            item.put("path", pl.path());
            item.put("position", List.of(lo[0], lo[1], lo[2]));
            item.put("min", List.of(lo[0], lo[1], lo[2]));
            item.put("max", List.of(hi[0], hi[1], hi[2]));
            item.put("size", List.of(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
            item.put("regionKeys", activeKeys);
            out.add(item);
        }
        return out;
    }

    /** 将多个投影文件批量合并到当前编辑会话，保留原 NBT 与各自独立坐标。 */
    public List<Map<String, Object>> composeSchematics(List<Path> files, List<int[]> requestedPositions) throws Exception {
        if (files == null || files.isEmpty()) throw new IllegalArgumentException("请选择至少一个要加载的投影文件");
        if (files.size() > 64) throw new IllegalArgumentException("单次最多批量组合 64 个投影");
        var next = copy(root);
        var regions = copy(root.getCompound("Regions").orElseThrow());
        var nextPlacements = new ArrayList<>(placements);

        int[] curLo = {Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE};
        int[] curHi = {Integer.MIN_VALUE, Integer.MIN_VALUE, Integer.MIN_VALUE};
        for (String key : regions.getKeys()) {
            var r = regions.getCompound(key).orElse(null);
            if (r == null) continue;
            int[] rb = regionBox(r);
            for (int a = 0; a < 3; a++) {
                curLo[a] = Math.min(curLo[a], rb[a]);
                curHi[a] = Math.max(curHi[a], rb[a + 3]);
            }
        }
        int nextAutoX = curHi[0] == Integer.MIN_VALUE ? 0 : curHi[0] + 2;
        int baseY = curLo[1] == Integer.MAX_VALUE ? 0 : curLo[1];
        int baseZ = curLo[2] == Integer.MAX_VALUE ? 0 : curLo[2];
        long addedBlocks = 0;

        for (int i = 0; i < files.size(); i++) {
            Path file = files.get(i).toAbsolutePath().normalize();
            NbtCompound incoming = SchematicFormats.read(file);
            var inRegions = incoming.getCompound("Regions").orElse(null);
            if (inRegions == null || inRegions.getKeys().isEmpty()) continue;

            int[] inLo = {Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE};
            int[] inHi = {Integer.MIN_VALUE, Integer.MIN_VALUE, Integer.MIN_VALUE};
            for (String key : inRegions.getKeys()) {
                var r = inRegions.getCompound(key).orElse(null);
                if (r == null) continue;
                int[] rb = regionBox(r);
                for (int a = 0; a < 3; a++) {
                    inLo[a] = Math.min(inLo[a], rb[a]);
                    inHi[a] = Math.max(inHi[a], rb[a + 3]);
                }
            }
            if (inLo[0] == Integer.MAX_VALUE) continue;

            int[] targetPos = (requestedPositions != null && i < requestedPositions.size()) ? requestedPositions.get(i) : null;
            int tx = targetPos != null ? targetPos[0] : nextAutoX;
            int ty = targetPos != null ? targetPos[1] : baseY;
            int tz = targetPos != null ? targetPos[2] : baseZ;
            int dx = tx - inLo[0], dy = ty - inLo[1], dz = tz - inLo[2];

            String displayName = bestDisplayName(incoming, file, "投影");

            var addedKeys = new ArrayList<String>();
            boolean singleRegion = inRegions.getKeys().size() == 1;
            for (String key : inRegions.getKeys()) {
                var r = inRegions.getCompound(key).orElse(null);
                if (r == null) continue;
                var rc = copy(r);
                var p = SubRegion.readBlockPos(rc, "Position");
                rc.put("Position", pos(p.x() + dx, p.y() + dy, p.z() + dz));
                String newKey = singleRegion ? displayName : (displayName + "/" + key);
                int suffix = 2;
                String candidate = newKey;
                while (regions.contains(candidate)) candidate = newKey + " #" + (suffix++);
                regions.put(candidate, rc);
                addedKeys.add(candidate);
                addedBlocks += countNonAirInRegion(rc);
            }
            if (!addedKeys.isEmpty()) {
                nextPlacements.add(new Placement("p" + (++placementSeq), displayName, file.toString(), List.copyOf(addedKeys)));
                if (targetPos == null) nextAutoX += Math.max(1, inHi[0] - inLo[0]) + 2;
            }
        }

        if (nextPlacements.size() == placements.size()) return placementsSummary();
        next.put("Regions", regions);
        recomputeMetadata(next, regions, addedBlocks, false);
        undo.push(new Frame(root, Set.of(), true, List.copyOf(placements)));
        if (undo.size() > 40) undo.removeLast();
        redo.clear();
        root = next;
        placements.clear();
        placements.addAll(nextPlacements);
        bulkPreview = true;
        return placementsSummary();
    }

    /** 平移指定投影（包括主投影或任一组合投影）到新的世界最小角坐标 [x, y, z]，返回实际位移 [dx, dy, dz]（未变动返回 null）。 */
    public int[] movePlacementWithDelta(String placementId, int[] targetPosition) {
        if (placementId == null || placementId.isBlank()) throw new IllegalArgumentException("缺少投影标识");
        if (targetPosition == null || targetPosition.length != 3) throw new IllegalArgumentException("无效的目标坐标");
        for (int a = 0; a < 3; a++) if (Math.abs(targetPosition[a]) > 30000000) throw new IllegalArgumentException("坐标超出范围");
        Placement target = findPlacement(placementId);
        if (target == null) throw new IllegalArgumentException("未找到指定投影：" + placementId);

        var regions = root.getCompound("Regions").orElseThrow();
        int[] lo = {Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE};
        for (String key : target.regionKeys()) {
            var r = regions.getCompound(key).orElse(null);
            if (r == null) continue;
            int[] rb = regionBox(r);
            for (int a = 0; a < 3; a++) lo[a] = Math.min(lo[a], rb[a]);
        }
        if (lo[0] == Integer.MAX_VALUE) return null;
        int dx = targetPosition[0] - lo[0], dy = targetPosition[1] - lo[1], dz = targetPosition[2] - lo[2];
        if (dx == 0 && dy == 0 && dz == 0) return null;

        var next = copy(root);
        var nextRegions = copy(regions);
        for (String key : target.regionKeys()) {
            var r = nextRegions.getCompound(key).orElse(null);
            if (r == null) continue;
            var rc = copy(r);
            var p = SubRegion.readBlockPos(rc, "Position");
            rc.put("Position", pos(p.x() + dx, p.y() + dy, p.z() + dz));
            nextRegions.put(key, rc);
        }
        next.put("Regions", nextRegions);
        recomputeMetadata(next, nextRegions, 0, false);
        undo.push(new Frame(root, Set.of(), true, List.copyOf(placements)));
        if (undo.size() > 40) undo.removeLast();
        redo.clear();
        root = next;
        bulkPreview = true;
        return new int[]{dx, dy, dz};
    }

    /** 平移指定投影（包括主投影或任一组合投影）到新的世界最小角坐标 [x, y, z]。 */
    public boolean movePlacement(String placementId, int[] targetPosition) {
        return movePlacementWithDelta(placementId, targetPosition) != null;
    }

    /** 从组合会话中移除指定投影（至少保留 1 个）。 */
    public boolean removePlacement(String placementId) {
        if (placements.size() <= 1) throw new IllegalArgumentException("至少保留一个投影");
        int idx = -1;
        for (int i = 0; i < placements.size(); i++) if (placements.get(i).id().equals(placementId)) { idx = i; break; }
        if (idx < 0) throw new IllegalArgumentException("未找到指定投影：" + placementId);

        var target = placements.get(idx);
        var next = copy(root);
        var regions = copy(root.getCompound("Regions").orElseThrow());
        var filtered = new NbtCompound();
        var removeSet = new HashSet<>(target.regionKeys());
        for (String key : regions.getKeys()) {
            if (!removeSet.contains(key)) {
                var r = regions.get(key).orElse(null);
                if (r != null) filtered.put(key, r);
            }
        }
        if (filtered.getKeys().isEmpty()) throw new IllegalArgumentException("至少保留一个投影区域");
        next.put("Regions", filtered);
        recomputeMetadata(next, filtered, 0, true);
        undo.push(new Frame(root, Set.of(), true, List.copyOf(placements)));
        if (undo.size() > 40) undo.removeLast();
        redo.clear();
        root = next;
        placements.remove(idx);
        bulkPreview = true;
        return true;
    }

    // ------------------------------------------------------------------
    // Single-block & region / WorldEdit batch operations
    // ------------------------------------------------------------------

    private static NbtCompound updateRegion(NbtCompound input, int[] xyz, NbtCompound value) {
        var region = copy(input);
        var palette = listCopy(input.getList("BlockStatePalette").orElseThrow());
        var old = storage(input);
        int oldBits = bits(palette.size()), id = -1;
        var raw = LitematicaSchematic.readBlockState(value);
        for (int i = 0; i < palette.size(); i++)
            if (LitematicaSchematic.readBlockState((NbtCompound) palette.get(i)).equals(raw)) { id = i; break; }
        if (id < 0) { id = palette.size(); palette.add(value); }
        int newBits = bits(palette.size());
        var size = SubRegion.readBlockPos(input, "Size");
        int[] at = local(input, xyz);
        long volume = (long) Math.abs(size.x()) * Math.abs(size.y()) * Math.abs(size.z());
        long index = ((long) at[1] * Math.abs(size.z()) + at[2]) * Math.abs(size.x()) + at[0];
        int previous = LitematicaSchematic.getAt(old, oldBits, index);
        var previousState = LitematicaSchematic.readBlockState((NbtCompound) palette.get(previous));
        PackedLongArray words = old;
        if (oldBits != newBits) {
            long length = (volume * newBits + 63) / 64;
            if (length > Integer.MAX_VALUE) throw new IllegalArgumentException("区域过大，无法扩展方块调色板");
            long[] repacked = new long[(int) length];
            for (long i = 0; i < volume; i++) {
                long v = LitematicaSchematic.getAt(old, oldBits, i), offset = i * newBits;
                int w = (int) (offset >>> 6), b = (int) (offset & 63);
                repacked[w] |= v << b;
                if (b + newBits > 64) repacked[w + 1] |= v >>> (64 - b);
            }
            words = PackedLongArray.wrap(repacked);
        }
        var changes = new HashMap<Integer, Long>();
        setWords(changes, words, newBits, index, id);
        region.put("BlockStates", new NbtPackedLongArray(words.withWords(changes))).put("BlockStatePalette", palette);
        // 同类型状态修改保留容器内容，替换或删除则清理旧数据。
        if (!previousState.blockId().equals(raw.blockId())) {
            for (String key : List.of("TileEntities", "PendingBlockTicks", "PendingFluidTicks")) {
                var list = input.getList(key).orElse(null);
                if (list == null) continue;
                var filtered = new NbtList();
                for (int i = 0; i < list.size(); i++) {
                    var item = list.get(i);
                    if (item instanceof NbtCompound c && c.getIntOrDefault("x", Integer.MIN_VALUE) == at[0] && c.getIntOrDefault("y", Integer.MIN_VALUE) == at[1] && c.getIntOrDefault("z", Integer.MIN_VALUE) == at[2]) continue;
                    filtered.add(item);
                }
                region.put(key, filtered);
            }
            if (isInventoryBlock(raw.blockId())) {
                var list = listCopy(region.getList("TileEntities").orElse(new NbtList()));
                list.add(new NbtCompound().putInt("x", at[0]).putInt("y", at[1]).putInt("z", at[2]).putString("id", containerEntityId(raw.blockId())).put("Items", new NbtList()));
                region.put("TileEntities", list);
            }
        }
        return region;
    }

    public boolean set(int[] xyz, NbtCompound value) {
        var before = state(xyz);
        if (LitematicaSchematic.readBlockState(before).equals(LitematicaSchematic.readBlockState(value))) return false;
        var next = copy(root);
        var regions = copy(root.getCompound("Regions").orElseThrow());
        var targets = new ArrayList<String>();
        for (String key : regions.getKeys()) {
            var region = regions.getCompound(key).orElse(null);
            if (region != null && local(region, xyz) != null) targets.add(key);
        }
        if (targets.isEmpty()) {
            int x = xyz[0], y = xyz[1], z = xyz[2];
            String name = "LiteKinda 编辑 " + x + "," + y + "," + z;
            while (regions.contains(name)) name += "_";
            var palette = new NbtList();
            palette.add(new NbtCompound().putString("Name", "minecraft:air"));
            regions.put(name, new NbtCompound().put("Position", pos(x, y, z)).put("Size", pos(1, 1, 1)).put("BlockStatePalette", palette).putLongArray("BlockStates", new long[1]).put("Entities", new NbtList()).put("TileEntities", new NbtList()));
            targets.add(name);
            attachRegionKeyToBase(name);
        }
        long delta = 0;
        for (int i = 0; i < targets.size(); i++) {
            String key = targets.get(i);
            var region = regions.getCompound(key).orElseThrow();
            var p = local(region, xyz);
            var size = SubRegion.readBlockPos(region, "Size");
            var palette = region.getList("BlockStatePalette").orElseThrow();
            long index = ((long) p[1] * Math.abs(size.z()) + p[2]) * Math.abs(size.x()) + p[0];
            var prev = (NbtCompound) palette.get(LitematicaSchematic.getAt(storage(region), bits(palette.size()), index));
            var replacement = i == targets.size() - 1 ? value : new NbtCompound().putString("Name", "minecraft:air");
            delta += (air(replacement) ? 0 : 1) - (air(prev) ? 0 : 1);
            regions.put(key, updateRegion(region, xyz, replacement));
        }
        next.put("Regions", regions);
        recomputeMetadata(next, regions, delta, false);
        var position = new Vec3i(xyz[0], xyz[1], xyz[2]);
        undo.push(new Frame(root, Set.of(position), false, List.copyOf(placements)));
        if (undo.size() > 40) undo.removeLast();
        redo.clear();
        root = next;
        touched.add(position);
        return true;
    }

    private void attachRegionKeyToBase(String key) {
        if (placements.isEmpty()) return;
        var base = placements.get(0);
        var keys = new ArrayList<>(base.regionKeys());
        keys.add(key);
        placements.set(0, new Placement(base.id(), base.name(), base.path(), List.copyOf(keys)));
    }

    private static boolean isInventoryBlock(String blockId) {
        String kind = blockId.substring(blockId.indexOf(':') + 1);
        return Set.of("chest", "trapped_chest", "barrel", "hopper", "dispenser", "dropper", "furnace", "blast_furnace", "smoker", "brewing_stand", "crafter").contains(kind) || kind.endsWith("shulker_box");
    }

    private static String containerEntityId(String blockId) {
        String kind = blockId.substring(blockId.indexOf(':') + 1);
        return blockId.equals("minecraft:trapped_chest") ? "minecraft:chest" : kind.endsWith("shulker_box") ? "minecraft:shulker_box" : blockId;
    }

    private static int ensurePaletteId(NbtList palette, NbtCompound value, UnresolvedBlockState parsed) {
        for (int i = 0; i < palette.size(); i++)
            if (LitematicaSchematic.readBlockState((NbtCompound) palette.get(i)).equals(parsed)) return i;
        int id = palette.size();
        palette.add(value);
        return id;
    }

    private static List<int[]> subtractBox(List<int[]> boxes, int[] cutter) {
        List<int[]> next = new ArrayList<>(boxes.size());
        for (int[] b : boxes) {
            if (cutter[0] >= b[3] || cutter[3] <= b[0] || cutter[1] >= b[4] || cutter[4] <= b[1] || cutter[2] >= b[5] || cutter[5] <= b[2]) {
                next.add(b);
                continue;
            }
            if (b[0] < cutter[0]) next.add(new int[]{b[0], b[1], b[2], cutter[0], b[4], b[5]});
            if (cutter[3] < b[3]) next.add(new int[]{cutter[3], b[1], b[2], b[3], b[4], b[5]});
            int x0 = Math.max(b[0], cutter[0]), x1 = Math.min(b[3], cutter[3]);
            if (b[1] < cutter[1]) next.add(new int[]{x0, b[1], b[2], x1, cutter[1], b[5]});
            if (cutter[4] < b[4]) next.add(new int[]{x0, cutter[4], b[2], x1, b[4], b[5]});
            int y0 = Math.max(b[1], cutter[1]), y1 = Math.min(b[4], cutter[4]);
            if (b[2] < cutter[2]) next.add(new int[]{x0, y0, b[2], x1, y1, cutter[2]});
            if (cutter[5] < b[5]) next.add(new int[]{x0, y0, cutter[5], x1, y1, b[5]});
        }
        return next;
    }

    private static void repackIfNeeded(NbtCompound region, NbtCompound input, PackedLongArray words, NbtList palette, Map<Integer, Long> changes, Set<Vec3i> clearedTiles, List<Vec3i> addedTiles, String entityId) {
        region.put("BlockStates", new NbtPackedLongArray(words.withWords(changes))).put("BlockStatePalette", palette);
        if (!clearedTiles.isEmpty()) {
            for (String listKey : List.of("TileEntities", "PendingBlockTicks", "PendingFluidTicks")) {
                var list = input.getList(listKey).orElse(null);
                if (list == null) continue;
                var filtered = new NbtList();
                for (int i = 0; i < list.size(); i++) {
                    var item = list.get(i);
                    if (item instanceof NbtCompound c && clearedTiles.contains(new Vec3i(c.getIntOrDefault("x", Integer.MIN_VALUE), c.getIntOrDefault("y", Integer.MIN_VALUE), c.getIntOrDefault("z", Integer.MIN_VALUE)))) continue;
                    filtered.add(item);
                }
                region.put(listKey, filtered);
            }
        }
        if (!addedTiles.isEmpty()) {
            var list = listCopy(region.getList("TileEntities").orElse(new NbtList()));
            for (var lp : addedTiles) list.add(new NbtCompound().putInt("x", lp.x()).putInt("y", lp.y()).putInt("z", lp.z()).putString("id", entityId).put("Items", new NbtList()));
            region.put("TileEntities", list);
        }
    }

    /** 批量填充或替换三维半开区间 [min, max)，单次记入撤销历史栈。 */
    public int fillRegion(int[] min, int[] max, NbtCompound value, java.util.function.Predicate<String> matchBlockId) {
        for (int a = 0; a < 3; a++)
            if (min[a] >= max[a] || Math.abs(min[a]) > 30000001 || Math.abs(max[a]) > 30000001)
                throw new IllegalArgumentException("无效的选区坐标范围");
        var next = copy(root);
        var regions = copy(root.getCompound("Regions").orElseThrow());
        var regionKeys = new ArrayList<>(regions.getKeys());
        var boxes = new ArrayList<int[]>();
        for (String key : regionKeys) {
            var r = regions.getCompound(key).orElse(null);
            boxes.add(r == null ? null : regionBox(r));
        }
        var targetParsed = LitematicaSchematic.readBlockState(value);
        boolean targetAir = air(value), targetInv = !targetAir && isInventoryBlock(targetParsed.blockId());
        var rawAir = new NbtCompound().putString("Name", "minecraft:air");
        var airParsed = LitematicaSchematic.readBlockState(rawAir);
        int changed = 0;
        long delta = 0;
        boolean bulk = false;
        var previewPositions = new LinkedHashSet<Vec3i>();

        for (int ri = 0; ri < regionKeys.size(); ri++) {
            int[] rb = boxes.get(ri);
            if (rb == null) continue;
            int ix0 = Math.max(min[0], rb[0]), iy0 = Math.max(min[1], rb[1]), iz0 = Math.max(min[2], rb[2]);
            int ix1 = Math.min(max[0], rb[3]), iy1 = Math.min(max[1], rb[4]), iz1 = Math.min(max[2], rb[5]);
            if (ix0 >= ix1 || iy0 >= iy1 || iz0 >= iz1) continue;
            if ((long) (ix1 - ix0) * (iy1 - iy0) * (iz1 - iz0) > 4_000_000L)
                throw new IllegalArgumentException("选区范围过大（单次编辑上限 4,000,000 格）");
            String key = regionKeys.get(ri);
            var input = regions.getCompound(key).orElseThrow();
            var region = copy(input);
            var palette = listCopy(input.getList("BlockStatePalette").orElseThrow());
            var old = storage(input);
            int oldBits = bits(palette.size());
            int sx = rb[3] - rb[0], sy = rb[4] - rb[1], sz = rb[5] - rb[2];
            long volume = (long) sx * sy * sz;
            var oldParsed = new UnresolvedBlockState[palette.size()];
            for (int i = 0; i < palette.size(); i++) oldParsed[i] = LitematicaSchematic.readBlockState((NbtCompound) palette.get(i));
            var laterBoxes = new ArrayList<int[]>();
            if (matchBlockId == null) {
                for (int rj = ri + 1; rj < boxes.size(); rj++) {
                    int[] b2 = boxes.get(rj);
                    if (b2 != null && b2[0] < ix1 && b2[3] > ix0 && b2[1] < iy1 && b2[4] > iy0 && b2[2] < iz1 && b2[5] > iz0) laterBoxes.add(b2);
                }
            }
            int targetId = -1, airId = -1;
            for (int y = iy0; y < iy1; y++)
                for (int z = iz0; z < iz1; z++)
                    for (int x = ix0; x < ix1; x++) {
                        var prev = oldParsed[LitematicaSchematic.getAt(old, oldBits, ((long) (y - rb[1]) * sz + (z - rb[2])) * sx + (x - rb[0]))];
                        if (matchBlockId != null && !matchBlockId.test(prev.blockId())) continue;
                        boolean shadowed = false;
                        for (int[] b2 : laterBoxes) if (x >= b2[0] && x < b2[3] && y >= b2[1] && y < b2[4] && z >= b2[2] && z < b2[5]) { shadowed = true; break; }
                        if (prev.equals(shadowed ? airParsed : targetParsed)) continue;
                        if (shadowed) { if (airId < 0) airId = ensurePaletteId(palette, rawAir, airParsed); }
                        else if (targetId < 0) targetId = ensurePaletteId(palette, value, targetParsed);
                    }
            if (targetId < 0 && airId < 0) continue;
            int newBits = bits(palette.size());
            PackedLongArray words = old;
            if (oldBits != newBits) {
                long length = (volume * newBits + 63) / 64;
                if (length > Integer.MAX_VALUE) throw new IllegalArgumentException("区域过大，无法扩展方块调色板");
                long[] repacked = new long[(int) length];
                for (long i = 0; i < volume; i++) {
                    long v = LitematicaSchematic.getAt(old, oldBits, i), offset = i * newBits;
                    int w = (int) (offset >>> 6), b = (int) (offset & 63);
                    repacked[w] |= v << b;
                    if (b + newBits > 64) repacked[w + 1] |= v >>> (64 - b);
                }
                words = PackedLongArray.wrap(repacked);
            }
            var wordChanges = new HashMap<Integer, Long>();
            var clearedTiles = new HashSet<Vec3i>();
            var addedTiles = new ArrayList<Vec3i>();
            for (int y = iy0; y < iy1; y++)
                for (int z = iz0; z < iz1; z++)
                    for (int x = ix0; x < ix1; x++) {
                        int lx = x - rb[0], ly = y - rb[1], lz = z - rb[2];
                        long idx = ((long) ly * sz + lz) * sx + lx;
                        var prev = oldParsed[LitematicaSchematic.getAt(old, oldBits, idx)];
                        if (matchBlockId != null && !matchBlockId.test(prev.blockId())) continue;
                        boolean shadowed = false;
                        for (int[] b2 : laterBoxes) if (x >= b2[0] && x < b2[3] && y >= b2[1] && y < b2[4] && z >= b2[2] && z < b2[5]) { shadowed = true; break; }
                        var want = shadowed ? airParsed : targetParsed;
                        if (prev.equals(want)) continue;
                        setWords(wordChanges, words, newBits, idx, shadowed ? airId : targetId);
                        delta += ((shadowed || targetAir) ? 0 : 1) - (isAirId(prev.blockId()) ? 0 : 1);
                        changed++;
                        if (!prev.blockId().equals(want.blockId())) {
                            var lp = new Vec3i(lx, ly, lz);
                            clearedTiles.add(lp);
                            if (!shadowed && targetInv) addedTiles.add(lp);
                        }
                        if (!bulk) {
                            if (changed <= 1024) previewPositions.add(new Vec3i(x, y, z));
                            else { bulk = true; previewPositions.clear(); }
                        }
                    }
            if (!wordChanges.isEmpty() || oldBits != newBits) {
                repackIfNeeded(region, input, words, palette, wordChanges, clearedTiles, addedTiles, containerEntityId(targetParsed.blockId()));
                regions.put(key, region);
            }
        }
        var addedRegionKeys = new ArrayList<String>();
        if (matchBlockId == null && !targetAir) {
            List<int[]> uncovered = new ArrayList<>();
            uncovered.add(new int[]{min[0], min[1], min[2], max[0], max[1], max[2]});
            for (int[] rb : boxes) if (rb != null && !uncovered.isEmpty()) uncovered = subtractBox(uncovered, rb);
            long uncoveredVol = 0;
            for (int[] b : uncovered) uncoveredVol += (long) (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]);
            if (uncoveredVol > 500_000L) throw new IllegalArgumentException("选区超出已有投影区域过多（新增空白区域上限 500,000 格）");
            for (int[] b : uncovered) {
                int sx = b[3] - b[0], sy = b[4] - b[1], sz = b[5] - b[2];
                long vol = (long) sx * sy * sz;
                if (vol <= 0) continue;
                String name = "LiteKinda 批量 " + b[0] + "," + b[1] + "," + b[2];
                while (regions.contains(name)) name += "_";
                var pal = new NbtList();
                pal.add(copy(rawAir));
                pal.add(copy(value));
                long[] packed = new long[(int) ((vol * 2 + 63) / 64)];
                Arrays.fill(packed, 0x5555555555555555L);
                int excess = (int) (vol * 2 % 64);
                if (excess != 0) packed[packed.length - 1] &= ((1L << excess) - 1);
                var tiles = new NbtList();
                if (targetInv) {
                    String entityId = containerEntityId(targetParsed.blockId());
                    for (int ly = 0; ly < sy; ly++)
                        for (int lz = 0; lz < sz; lz++)
                            for (int lx = 0; lx < sx; lx++)
                                tiles.add(new NbtCompound().putInt("x", lx).putInt("y", ly).putInt("z", lz).putString("id", entityId).put("Items", new NbtList()));
                }
                regions.put(name, new NbtCompound().put("Position", pos(b[0], b[1], b[2])).put("Size", pos(sx, sy, sz)).put("BlockStatePalette", pal).putLongArray("BlockStates", packed).put("Entities", new NbtList()).put("TileEntities", tiles));
                addedRegionKeys.add(name);
                delta += vol;
                changed += (int) vol;
                if (!bulk) {
                    if (changed <= 1024) {
                        for (int z = b[2]; z < b[5]; z++)
                            for (int y = b[1]; y < b[4]; y++)
                                for (int x = b[0]; x < b[3]; x++)
                                    previewPositions.add(new Vec3i(x, y, z));
                    } else { bulk = true; previewPositions.clear(); }
                }
            }
        }
        if (changed == 0) return 0;
        next.put("Regions", regions);
        recomputeMetadata(next, regions, delta, false);
        undo.push(new Frame(root, bulk ? Set.of() : Set.copyOf(previewPositions), bulk, List.copyOf(placements)));
        if (undo.size() > 40) undo.removeLast();
        redo.clear();
        root = next;
        for (String k : addedRegionKeys) attachRegionKeyToBase(k);
        if (bulk) bulkPreview = true;
        else touched.addAll(previewPositions);
        return changed;
    }

    /** 批量写入任意稀疏坐标集合（创世神形状、粘贴、堆叠、移动、覆盖、镂空等共用），单次记入撤销栈。 */
    public int applySparseEdits(Map<Vec3i, NbtCompound> writes, Map<Vec3i, NbtCompound> tileEntities) {
        if (writes == null || writes.isEmpty()) return 0;
        if (writes.size() > 500_000) throw new IllegalArgumentException("单次批量放置/删除不能超过 500,000 格");

        var next = copy(root);
        var regions = copy(root.getCompound("Regions").orElseThrow());
        var regionKeys = new ArrayList<>(regions.getKeys());
        var boxes = new ArrayList<int[]>();
        for (String key : regionKeys) {
            var r = regions.getCompound(key).orElse(null);
            boxes.add(r == null ? null : regionBox(r));
        }

        // 先按区域归类现有区域内的改动，超出任何区域且非空气的归入新增稀疏区。
        var perRegion = new LinkedHashMap<Integer, Map<Vec3i, NbtCompound>>();
        var uncovered = new LinkedHashMap<Vec3i, NbtCompound>();
        var rawAir = new NbtCompound().putString("Name", "minecraft:air");

        for (var entry : writes.entrySet()) {
            var p = entry.getKey();
            var val = entry.getValue();
            int lastHit = -1;
            var hitIndices = new ArrayList<Integer>(2);
            for (int ri = 0; ri < boxes.size(); ri++) {
                int[] rb = boxes.get(ri);
                if (rb != null && p.x() >= rb[0] && p.x() < rb[3] && p.y() >= rb[1] && p.y() < rb[4] && p.z() >= rb[2] && p.z() < rb[5]) {
                    hitIndices.add(ri);
                    lastHit = ri;
                }
            }
            if (lastHit >= 0) {
                for (int ri : hitIndices) {
                    perRegion.computeIfAbsent(ri, k -> new LinkedHashMap<>()).put(p, ri == lastHit ? val : rawAir);
                }
            } else if (!air(val)) {
                uncovered.put(p, val);
            }
        }

        int changed = 0;
        long delta = 0;
        boolean bulk = writes.size() > 1024;
        var previewPositions = new LinkedHashSet<Vec3i>();

        for (var entry : perRegion.entrySet()) {
            int ri = entry.getKey();
            int[] rb = boxes.get(ri);
            String key = regionKeys.get(ri);
            var input = regions.getCompound(key).orElseThrow();
            var region = copy(input);
            var palette = listCopy(input.getList("BlockStatePalette").orElseThrow());
            var old = storage(input);
            int oldBits = bits(palette.size());
            int sx = rb[3] - rb[0], sy = rb[4] - rb[1], sz = rb[5] - rb[2];
            long volume = (long) sx * sy * sz;
            var oldParsed = new ArrayList<UnresolvedBlockState>(palette.size());
            for (int i = 0; i < palette.size(); i++) oldParsed.add(LitematicaSchematic.readBlockState((NbtCompound) palette.get(i)));

            var desired = new LinkedHashMap<Vec3i, Integer>();
            var desiredStates = new LinkedHashMap<Vec3i, UnresolvedBlockState>();
            for (var we : entry.getValue().entrySet()) {
                var p = we.getKey();
                var val = we.getValue();
                var parsed = LitematicaSchematic.readBlockState(val);
                long idx = ((long) (p.y() - rb[1]) * sz + (p.z() - rb[2])) * sx + (p.x() - rb[0]);
                var prev = oldParsed.get(LitematicaSchematic.getAt(old, oldBits, idx));
                if (prev.equals(parsed) && (tileEntities == null || !tileEntities.containsKey(p))) continue;
                int pid = ensurePaletteId(palette, copy(val), parsed);
                while (oldParsed.size() < palette.size()) oldParsed.add(LitematicaSchematic.readBlockState((NbtCompound) palette.get(oldParsed.size())));
                desired.put(p, pid);
                desiredStates.put(p, parsed);
            }
            if (desired.isEmpty()) continue;

            int newBits = bits(palette.size());
            PackedLongArray words = old;
            if (oldBits != newBits) {
                long length = (volume * newBits + 63) / 64;
                if (length > Integer.MAX_VALUE) throw new IllegalArgumentException("区域过大，无法扩展方块调色板");
                long[] repacked = new long[(int) length];
                for (long i = 0; i < volume; i++) {
                    long v = LitematicaSchematic.getAt(old, oldBits, i), offset = i * newBits;
                    int w = (int) (offset >>> 6), b = (int) (offset & 63);
                    repacked[w] |= v << b;
                    if (b + newBits > 64) repacked[w + 1] |= v >>> (64 - b);
                }
                words = PackedLongArray.wrap(repacked);
            }
            var wordChanges = new HashMap<Integer, Long>();
            var clearedTiles = new HashSet<Vec3i>();
            var customTiles = new ArrayList<NbtCompound>();
            for (var de : desired.entrySet()) {
                var p = de.getKey();
                int lx = p.x() - rb[0], ly = p.y() - rb[1], lz = p.z() - rb[2];
                long idx = ((long) ly * sz + lz) * sx + lx;
                var prev = oldParsed.get(LitematicaSchematic.getAt(old, oldBits, idx));
                var want = desiredStates.get(p);
                setWords(wordChanges, words, newBits, idx, de.getValue());
                delta += (isAirId(want.blockId()) ? 0 : 1) - (isAirId(prev.blockId()) ? 0 : 1);
                changed++;
                if (!bulk) {
                    if (changed <= 1024) previewPositions.add(p);
                    else { bulk = true; previewPositions.clear(); }
                }
                NbtCompound customTile = tileEntities != null ? tileEntities.get(p) : null;
                if (!prev.blockId().equals(want.blockId()) || customTile != null) {
                    clearedTiles.add(new Vec3i(lx, ly, lz));
                    if (customTile != null) {
                        var tc = copy(customTile);
                        tc.putInt("x", lx).putInt("y", ly).putInt("z", lz);
                        customTiles.add(tc);
                    } else if (!isAirId(want.blockId()) && isInventoryBlock(want.blockId())) {
                        customTiles.add(new NbtCompound().putInt("x", lx).putInt("y", ly).putInt("z", lz).putString("id", containerEntityId(want.blockId())).put("Items", new NbtList()));
                    }
                }
            }
            region.put("BlockStates", new NbtPackedLongArray(words.withWords(wordChanges))).put("BlockStatePalette", palette);
            if (!clearedTiles.isEmpty()) {
                for (String listKey : List.of("TileEntities", "PendingBlockTicks", "PendingFluidTicks")) {
                    var list = input.getList(listKey).orElse(null);
                    if (list == null) continue;
                    var filtered = new NbtList();
                    for (int i = 0; i < list.size(); i++) {
                        var item = list.get(i);
                        if (item instanceof NbtCompound c && clearedTiles.contains(new Vec3i(c.getIntOrDefault("x", Integer.MIN_VALUE), c.getIntOrDefault("y", Integer.MIN_VALUE), c.getIntOrDefault("z", Integer.MIN_VALUE)))) continue;
                        filtered.add(item);
                    }
                    region.put(listKey, filtered);
                }
            }
            if (!customTiles.isEmpty()) {
                var list = listCopy(region.getList("TileEntities").orElse(new NbtList()));
                for (var tc : customTiles) list.add(tc);
                region.put("TileEntities", list);
            }
            regions.put(key, region);
        }

        String addedKey = null;
        if (!uncovered.isEmpty()) {
            int[] lo = {Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE};
            int[] hi = {Integer.MIN_VALUE, Integer.MIN_VALUE, Integer.MIN_VALUE};
            for (var p : uncovered.keySet()) {
                lo[0] = Math.min(lo[0], p.x()); lo[1] = Math.min(lo[1], p.y()); lo[2] = Math.min(lo[2], p.z());
                hi[0] = Math.max(hi[0], p.x()); hi[1] = Math.max(hi[1], p.y()); hi[2] = Math.max(hi[2], p.z());
            }
            int sx = hi[0] - lo[0] + 1, sy = hi[1] - lo[1] + 1, sz = hi[2] - lo[2] + 1;
            long vol = (long) sx * sy * sz;
            if (vol > 2_000_000L) throw new IllegalArgumentException("超出原投影范围的新增包围盒过大（上限 2,000,000 格）");
            var pal = new NbtList();
            pal.add(copy(rawAir));
            var ids = new LinkedHashMap<UnresolvedBlockState, Integer>();
            ids.put(LitematicaSchematic.readBlockState(rawAir), 0);
            var encoded = new ArrayList<Map.Entry<Vec3i, Integer>>(uncovered.size());
            for (var ue : uncovered.entrySet()) {
                var parsed = LitematicaSchematic.readBlockState(ue.getValue());
                Integer pid = ids.get(parsed);
                if (pid == null) {
                    pid = pal.size();
                    pal.add(copy(ue.getValue()));
                    ids.put(parsed, pid);
                }
                encoded.add(Map.entry(ue.getKey(), pid));
            }
            int b = bits(pal.size());
            long[] packed = new long[(int) ((vol * b + 63) / 64)];
            var tiles = new NbtList();
            for (var ee : encoded) {
                var p = ee.getKey();
                int lx = p.x() - lo[0], ly = p.y() - lo[1], lz = p.z() - lo[2];
                long idx = ((long) ly * sz + lz) * sx + lx;
                long offset = idx * b;
                int w = (int) (offset >>> 6), shift = (int) (offset & 63);
                long val = ee.getValue();
                packed[w] |= val << shift;
                if (shift + b > 64) packed[w + 1] |= val >>> (64 - shift);
                NbtCompound customTile = tileEntities != null ? tileEntities.get(p) : null;
                if (customTile != null) {
                    var tc = copy(customTile);
                    tc.putInt("x", lx).putInt("y", ly).putInt("z", lz);
                    tiles.add(tc);
                } else {
                    var parsed = LitematicaSchematic.readBlockState(uncovered.get(p));
                    if (isInventoryBlock(parsed.blockId())) {
                        tiles.add(new NbtCompound().putInt("x", lx).putInt("y", ly).putInt("z", lz).putString("id", containerEntityId(parsed.blockId())).put("Items", new NbtList()));
                    }
                }
                delta++;
                changed++;
                if (!bulk) {
                    if (changed <= 1024) previewPositions.add(p);
                    else { bulk = true; previewPositions.clear(); }
                }
            }
            String name = "LiteKinda 批量 " + lo[0] + "," + lo[1] + "," + lo[2];
            while (regions.contains(name)) name += "_";
            regions.put(name, new NbtCompound().put("Position", pos(lo[0], lo[1], lo[2])).put("Size", pos(sx, sy, sz)).put("BlockStatePalette", pal).putLongArray("BlockStates", packed).put("Entities", new NbtList()).put("TileEntities", tiles));
            addedKey = name;
        }

        if (changed == 0) return 0;
        next.put("Regions", regions);
        recomputeMetadata(next, regions, delta, false);
        undo.push(new Frame(root, bulk ? Set.of() : Set.copyOf(previewPositions), bulk, List.copyOf(placements)));
        if (undo.size() > 40) undo.removeLast();
        redo.clear();
        root = next;
        if (addedKey != null) attachRegionKeyToBase(addedKey);
        if (bulk) bulkPreview = true;
        else touched.addAll(previewPositions);
        return changed;
    }

    /** 读取选区 [min, max) 内的方块与方块实体用于 //copy / //cut / //stack / //move。 */
    public Clipboard copyRegion(int[] min, int[] max) {
        for (int a = 0; a < 3; a++) if (min[a] >= max[a]) throw new IllegalArgumentException("无效的选区范围");
        long vol = (long) (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
        if (vol > 2_000_000L) throw new IllegalArgumentException("复制选区过大（上限 2,000,000 格）");
        var blocks = new LinkedHashMap<Vec3i, NbtCompound>();
        var tiles = new LinkedHashMap<Vec3i, NbtCompound>();
        var regions = root.getCompound("Regions").orElseThrow();
        for (String key : regions.getKeys()) {
            var r = regions.getCompound(key).orElse(null);
            if (r == null) continue;
            int[] rb = regionBox(r);
            int ix0 = Math.max(min[0], rb[0]), iy0 = Math.max(min[1], rb[1]), iz0 = Math.max(min[2], rb[2]);
            int ix1 = Math.min(max[0], rb[3]), iy1 = Math.min(max[1], rb[4]), iz1 = Math.min(max[2], rb[5]);
            if (ix0 >= ix1 || iy0 >= iy1 || iz0 >= iz1) continue;
            int sx = rb[3] - rb[0], sz = rb[5] - rb[2];
            var palette = r.getList("BlockStatePalette").orElseThrow();
            var words = storage(r);
            int b = bits(palette.size());
            var tileLookup = new HashMap<Vec3i, NbtCompound>();
            var teList = r.getList("TileEntities").orElse(null);
            if (teList != null) {
                for (var te : teList.getCompounds()) {
                    tileLookup.put(new Vec3i(te.getIntOrDefault("x", 0), te.getIntOrDefault("y", 0), te.getIntOrDefault("z", 0)), te);
                }
            }
            for (int y = iy0; y < iy1; y++)
                for (int z = iz0; z < iz1; z++)
                    for (int x = ix0; x < ix1; x++) {
                        int lx = x - rb[0], ly = y - rb[1], lz = z - rb[2];
                        long idx = ((long) ly * sz + lz) * sx + lx;
                        int pid = LitematicaSchematic.getAt(words, b, idx);
                        if (pid < 0 || pid >= palette.size()) continue;
                        var st = (NbtCompound) palette.get(pid);
                        var rel = new Vec3i(x - min[0], y - min[1], z - min[2]);
                        if (air(st)) {
                            blocks.remove(rel);
                            tiles.remove(rel);
                        } else {
                            if (blocks.size() >= 500_000) throw new IllegalArgumentException("复制的非空气方块过多（上限 500,000 格）");
                            blocks.put(rel, copy(st));
                            var te = tileLookup.get(new Vec3i(lx, ly, lz));
                            if (te != null) tiles.put(rel, copy(te));
                            else tiles.remove(rel);
                        }
                    }
        }
        return new Clipboard(new int[]{max[0] - min[0], max[1] - min[1], max[2] - min[2]}, blocks, tiles);
    }

    public int pasteClipboard(int[] origin, Clipboard clip, boolean pasteAir) {
        if (clip == null) throw new IllegalArgumentException("剪贴板为空，请先执行 //copy 或 //cut");
        var writes = new LinkedHashMap<Vec3i, NbtCompound>();
        var tiles = new LinkedHashMap<Vec3i, NbtCompound>();
        if (pasteAir) {
            var rawAir = new NbtCompound().putString("Name", "minecraft:air");
            long vol = (long) clip.size()[0] * clip.size()[1] * clip.size()[2];
            if (vol > 500_000L) throw new IllegalArgumentException("含空气粘贴范围过大（上限 500,000 格）");
            for (int y = 0; y < clip.size()[1]; y++)
                for (int z = 0; z < clip.size()[2]; z++)
                    for (int x = 0; x < clip.size()[0]; x++)
                        writes.put(new Vec3i(origin[0] + x, origin[1] + y, origin[2] + z), rawAir);
        }
        for (var e : clip.blocks().entrySet()) {
            var r = e.getKey();
            var wp = new Vec3i(origin[0] + r.x(), origin[1] + r.y(), origin[2] + r.z());
            writes.put(wp, e.getValue());
            var te = clip.tileEntities().get(r);
            if (te != null) tiles.put(wp, te);
        }
        return applySparseEdits(writes, tiles);
    }

    public int stackRegion(int[] min, int[] max, int[] dir, int count) {
        if (count < 1 || count > 128) throw new IllegalArgumentException("堆叠次数需为 1–128 的整数");
        var clip = copyRegion(min, max);
        if (clip.blocks().isEmpty()) return 0;
        if ((long) clip.blocks().size() * count > 500_000L) throw new IllegalArgumentException("堆叠总方块数超过上限 500,000 格");
        var writes = new LinkedHashMap<Vec3i, NbtCompound>();
        var tiles = new LinkedHashMap<Vec3i, NbtCompound>();
        int sx = max[0] - min[0], sy = max[1] - min[1], sz = max[2] - min[2];
        for (int k = 1; k <= count; k++) {
            int ox = min[0] + dir[0] * sx * k;
            int oy = min[1] + dir[1] * sy * k;
            int oz = min[2] + dir[2] * sz * k;
            for (var e : clip.blocks().entrySet()) {
                var r = e.getKey();
                var wp = new Vec3i(ox + r.x(), oy + r.y(), oz + r.z());
                writes.put(wp, e.getValue());
                var te = clip.tileEntities().get(r);
                if (te != null) tiles.put(wp, te);
            }
        }
        return applySparseEdits(writes, tiles);
    }

    public int moveRegion(int[] min, int[] max, int[] offset, NbtCompound fillOld) {
        var clip = copyRegion(min, max);
        var rawFill = fillOld != null ? fillOld : new NbtCompound().putString("Name", "minecraft:air");
        var writes = new LinkedHashMap<Vec3i, NbtCompound>();
        var tiles = new LinkedHashMap<Vec3i, NbtCompound>();
        long vol = (long) (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
        if (vol > 400_000L) throw new IllegalArgumentException("移动选区过大（上限 400,000 格）");
        for (int y = min[1]; y < max[1]; y++)
            for (int z = min[2]; z < max[2]; z++)
                for (int x = min[0]; x < max[0]; x++)
                    writes.put(new Vec3i(x, y, z), rawFill);
        for (var e : clip.blocks().entrySet()) {
            var r = e.getKey();
            var wp = new Vec3i(min[0] + offset[0] + r.x(), min[1] + offset[1] + r.y(), min[2] + offset[2] + r.z());
            writes.put(wp, e.getValue());
            var te = clip.tileEntities().get(r);
            if (te != null) tiles.put(wp, te);
        }
        return applySparseEdits(writes, tiles);
    }

    public boolean undo() {
        if (undo.isEmpty()) return false;
        var frame = undo.pop();
        redo.push(new Frame(root, frame.positions(), frame.bulk(), List.copyOf(placements)));
        root = frame.root();
        if (frame.placements() != null && !frame.placements().isEmpty()) {
            placements.clear();
            placements.addAll(frame.placements());
        }
        if (frame.bulk()) bulkPreview = true;
        else touched.addAll(frame.positions());
        return true;
    }

    public boolean redo() {
        if (redo.isEmpty()) return false;
        var frame = redo.pop();
        undo.push(new Frame(root, frame.positions(), frame.bulk(), List.copyOf(placements)));
        root = frame.root();
        if (frame.placements() != null && !frame.placements().isEmpty()) {
            placements.clear();
            placements.addAll(frame.placements());
        }
        if (frame.bulk()) bulkPreview = true;
        else touched.addAll(frame.positions());
        return true;
    }

    public Map<String, Object> status() {
        return Map.of("undo", undo.size(), "redo", redo.size(), "source", source.toAbsolutePath().toString(), "placements", placementsSummary());
    }

    public void write(Path target) throws Exception {
        var output = copy(root);
        var metadata = copy(root.getCompoundOrDefault("Metadata", new NbtCompound()));
        metadata.putString("Author", "LiteKinda").putLong("TimeModified", System.currentTimeMillis());
        output.put("Metadata", metadata);
        target = target.toAbsolutePath();
        Files.createDirectories(target.getParent());
        Path temp = Files.createTempFile(target.getParent(), "projection-edit-", ".tmp");
        try {
            NbtFileUtils.writeCompressed(temp, output);
            try { Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE); }
            catch (AtomicMoveNotSupportedException e) { Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING); }
        } finally {
            Files.deleteIfExists(temp);
        }
    }
}
