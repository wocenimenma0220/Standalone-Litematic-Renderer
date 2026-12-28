package io.github.litematicrender.schematic;

import io.github.litematicrender.nbt.NbtCompound;
import io.github.litematicrender.nbt.NbtList;
import io.github.litematicrender.nbt.NbtScalars;
import io.github.litematicrender.nbt.NbtPackedLongArray;
import io.github.litematicrender.nbt.PackedLongArray;
import io.github.litematicrender.nbt.io.NbtFileUtils;
import io.github.litematicrender.world.BlockRegistry;
import io.github.litematicrender.world.BlockState;
import io.github.litematicrender.world.Vec3i;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 投影读取器，参考 litematica 的区域解析和位压缩方块容器。 */
public final class LitematicaSchematic {
    public static final int MAX_SUPPORTED_VERSION = 7;


    public static final class Metadata {
        public String name = "?";
        public String author = "?";
        public String description = "";
        public int regionCount;
        public long timeCreated;
        public long timeModified;
        public int totalBlocks;
        public int totalVolume;
        public Vec3i enclosingSize = Vec3i.ZERO;
        public int schematicVersion;
        public int minecraftDataVersion;
        public int[] previewImageData;

        static Metadata read(NbtCompound tag) {
            Metadata m = new Metadata();
            m.name = tag.getStringOrDefault("Name", "?");
            m.author = tag.getStringOrDefault("Author", "?");
            m.description = tag.getStringOrDefault("Description", "");
            m.regionCount = tag.getIntOrDefault("RegionCount", 0);
            m.timeCreated = tag.getLongOrDefault("TimeCreated", 0L);
            m.timeModified = tag.getLongOrDefault("TimeModified", 0L);
            m.totalBlocks = tag.getIntOrDefault("TotalBlocks", 0);
            m.totalVolume = tag.getIntOrDefault("TotalVolume", 0);
            m.enclosingSize = SubRegion.readBlockPos(tag, "EnclosingSize");
            m.schematicVersion = tag.getIntOrDefault("SchematicVersion", 0);
            m.minecraftDataVersion = tag.getIntOrDefault("MinecraftDataVersion", 0);
            NbtList prevList = tag.getList("PreviewImageData").orElse(null);
            if (prevList != null && !prevList.isEmpty()) {
                m.previewImageData = new int[prevList.size()];
                for (int i = 0; i < prevList.size(); i++) m.previewImageData[i] = prevList.getIntAt(i);
            }
            NbtScalars.NbtIntArray arr = tag.getIntArray("PreviewImageData").orElse(null);
            if (arr != null) m.previewImageData = arr.value;
            return m;
        }
    }


    public static final class BlockContainer {
        public final int sizeX, sizeY, sizeZ;
        public final int bits;
        public final PackedLongArray storage;
        /** 已解析的调色板，索引 0 通常表示空气。 */
        public final BlockState[] palette;

        BlockContainer(int sizeX, int sizeY, int sizeZ, int bits, PackedLongArray storage, BlockState[] palette) {
            this.sizeX = sizeX;
            this.sizeY = sizeY;
            this.sizeZ = sizeZ;
            this.bits = bits;
            this.storage = storage;
            this.palette = palette;
        }

        public long totalVolume() {
            return (long) sizeX * sizeY * sizeZ;
        }


        private static long index(int sizeX, int sizeZ, int x, int y, int z) {
            return (long) y * sizeZ * sizeX + (long) z * sizeX + x;
        }

        public BlockState get(int x, int y, int z) {
            if (x < 0 || y < 0 || z < 0 || x >= this.sizeX || y >= this.sizeY || z >= this.sizeZ) {
                return BlockState.air();
            }
            int paletteId = getAt(this.storage, this.bits, index(this.sizeX, this.sizeZ, x, y, z));
            if (paletteId < 0 || paletteId >= this.palette.length) return BlockState.air();
            BlockState s = this.palette[paletteId];
            return s == null ? BlockState.air() : s;
        }

        /** 以压缩字为单位跳过全零区域，遍历非空气方块。 */
        public interface NonAirConsumer {
            void accept(int x, int y, int z, BlockState state);
        }

        public void forEachNonAir(NonAirConsumer consumer) {
            forEachNonAirYRange(0,this.sizeY,consumer);
        }

        /** Visits only [yStart,yEnd), preserving the exact y,z,x order of the full scan. */
        public void forEachNonAirYRange(int yStart,int yEnd,NonAirConsumer consumer) {
            int bits = this.bits;
            PackedLongArray packed = this.storage;
            int firstY=Math.max(0,yStart),lastY=Math.min(this.sizeY,yEnd);
            if (packed.length() == 0||firstY>=lastY) return;
            boolean zeroMeansAir = this.palette.length == 0 || this.palette[0].isAir();
            for (int y = firstY; y < lastY; y++) {
                if(Thread.currentThread().isInterrupted())throw new java.util.concurrent.CancellationException("投影扫描已取消");
                for (int z = 0; z < this.sizeZ; z++) {
                    long rowStart = ((long) y * this.sizeZ + z) * this.sizeX;
                    long rowEnd = rowStart + this.sizeX;
                    int firstWord = (int) ((rowStart * bits) >>> 6);
                    int lastWord = (int) (((rowEnd - 1L) * bits) >>> 6);
                    long lastProcessedIndex = rowStart - 1L;
                    for (int wordIndex = firstWord; wordIndex <= lastWord; wordIndex++) {
                        if (wordIndex >= packed.length()) break;
                        if (zeroMeansAir && packed.zeroPage(wordIndex)) {
                            wordIndex=Math.min(lastWord,((wordIndex/PackedLongArray.PAGE_WORDS)+1)*PackedLongArray.PAGE_WORDS-1);
                            continue;
                        }
                        if (zeroMeansAir && packed.get(wordIndex) == 0L) {
                            continue;
                        }
                        long firstIndex = Math.max(rowStart, ((long) wordIndex * 64L) / bits);
                        long finalIndex = Math.min(rowEnd - 1L, ((((long) wordIndex + 1L) * 64L) - 1L) / bits);
                        for (long idx = firstIndex; idx <= finalIndex; idx++) {
                            if (idx <= lastProcessedIndex) continue;
                            lastProcessedIndex = idx;
                            int stateId = getAt(packed, bits, idx);
                            if (stateId < 0 || stateId >= this.palette.length) continue;
                            BlockState state = this.palette[stateId];
                            if (state == null || state.isAir()) continue;
                            int x = (int) (idx - rowStart);
                            consumer.accept(x, y, z, state);
                        }
                    }
                }
            }
        }
    }


    public static int getAt(long[] longArray, int bitsPerEntry, long index) {
        return getAt(PackedLongArray.wrap(longArray),bitsPerEntry,index);
    }

    public static int getAt(PackedLongArray longArray, int bitsPerEntry, long index) {
        long startOffset = index * (long) bitsPerEntry;
        int startArrIndex = (int) (startOffset >> 6);
        int endArrIndex = (int) ((((index + 1L) * (long) bitsPerEntry) - 1L) >> 6);
        int startBitOffset = (int) (startOffset & 0x3F);
        long maxEntryValue = (1L << bitsPerEntry) - 1L;
        if (startArrIndex >= longArray.length()) return 0;
        if (startArrIndex == endArrIndex) {
            return (int) (longArray.get(startArrIndex) >>> startBitOffset & maxEntryValue);
        } else {
            if (endArrIndex >= longArray.length()) endArrIndex = longArray.length() - 1;
            int endOffset = 64 - startBitOffset;
            return (int) ((longArray.get(startArrIndex) >>> startBitOffset | longArray.get(endArrIndex) << endOffset) & maxEntryValue);
        }
    }


    public static final class Region {
        public final String name;
        public Vec3i position;
        public final Vec3i size;
        public BlockContainer blocks;
        public final Map<Long, NbtCompound> blockEntities;
        public List<UnresolvedBlockState> storedPalette = List.of();
        public List<SchematicEntity> entities = List.of();
        public Map<String,String> storedProperties(int x,int y,int z) {
            int index=getAt(this.blocks.storage,this.blocks.bits,((long)y*this.blocks.sizeZ+z)*this.blocks.sizeX+x);
            if(index>=0 && index<this.storedPalette.size()) return this.storedPalette.get(index).properties();
            var result=new LinkedHashMap<String,String>(); var state=this.blocks.get(x,y,z);
            for(var property:state.properties) result.put(property.name(),state.getValue(property.name()));
            return result;
        }

        Region(String name, Vec3i position, Vec3i size, BlockContainer blocks, Map<Long, NbtCompound> blockEntities) {
            this.name = name;
            this.position = position;
            this.size = size;
            this.blocks = blocks;
            this.blockEntities = blockEntities;
        }

        public Vec3i absSize() {
            return new Vec3i(Math.abs(this.size.x()), Math.abs(this.size.y()), Math.abs(this.size.z()));
        }
        /** 方块存储从最小角开始，实体 Pos 则相对最初保存的区域角点。 */
        public Vec3i blockOrigin(){return new Vec3i(position.x()+Math.min(0,size.x()+1),position.y()+Math.min(0,size.y()+1),position.z()+Math.min(0,size.z()+1));}
    }


    private Metadata metadata = new Metadata();
    private final LinkedHashMap<String, Region> regions = new LinkedHashMap<>();
    public int version;
    public int subVersion;
    public int minecraftDataVersion;
    public String sourceFormat = "";
    public int pendingBlockTickCount;
    public int pendingFluidTickCount;

    public static LitematicaSchematic load(Path file) throws IOException {
        if (!Files.isRegularFile(file)) throw new IOException("Not a file: " + file);
        NbtCompound root = SchematicFormats.read(file);
        LitematicaSchematic schem = new LitematicaSchematic();
        schem.readFromData(root);
        return schem;
    }

    /** 实时编辑复用不可变压缩页，避免磁盘写入后再读取。 */
    public static LitematicaSchematic fromData(NbtCompound root){
        try{var schematic=new LitematicaSchematic();schematic.readFromData(root);return schematic;}catch(IOException error){throw new IllegalArgumentException("编辑数据无效",error);}
    }
    private void readFromData(NbtCompound root) throws IOException {
        if (!root.contains("Version")) {
            throw new IOException("Missing schematic Version");
        }
        this.version = root.getIntOrDefault("Version", -1);
        this.subVersion = root.getIntOrDefault("SubVersion", 0);
        this.minecraftDataVersion = root.getIntOrDefault("MinecraftDataVersion", 0);
        this.sourceFormat = root.getStringOrDefault("SourceFormat", "");
        this.pendingBlockTickCount = 0;
        this.pendingFluidTickCount = 0;
        if (this.version < 1 || this.version > MAX_SUPPORTED_VERSION) {
            throw new IOException("Unsupported schematic version: " + this.version);
        }
        this.metadata = Metadata.read(root.getCompoundOrDefault("Metadata", new NbtCompound()));
        NbtCompound regionsTag = root.getCompound("Regions").orElse(null);
        if (regionsTag == null) {
            throw new IOException("Missing Regions");
        }
        for (String regionName : regionsTag.getKeys()) {
            NbtCompound regionTag = regionsTag.getCompound(regionName).orElse(null);
            if (regionTag == null) continue;
            Vec3i pos = SubRegion.readBlockPos(regionTag, "Position");
            Vec3i size = SubRegion.readBlockPos(regionTag, "Size");
            if (size.x() == 0 && size.y() == 0 && size.z() == 0) continue;


            List<UnresolvedBlockState> rawPalette = readRawPalette(regionTag);
            var statesTag = regionTag.get("BlockStates").orElse(null);
            PackedLongArray storage=statesTag instanceof NbtPackedLongArray packed?packed.value
                :statesTag instanceof NbtScalars.NbtLongArray dense?PackedLongArray.wrap(dense.value):null;
            if (storage == null) continue;
            int bits = Math.max(2, 32 - Integer.numberOfLeadingZeros(Math.max(1, rawPalette.size() - 1)));
            Vec3i absSize = new Vec3i(Math.abs(size.x()), Math.abs(size.y()), Math.abs(size.z()));
            Region region = new Region(regionName, pos, size, null, readBlockEntities(regionTag, pos));
            region.storedPalette = List.copyOf(rawPalette);
            region.entities = SchematicEntity.read(regionTag,this.version);
            regionTag.getList("PendingBlockTicks").ifPresent(list -> this.pendingBlockTickCount += list.size());
            regionTag.getList("PendingFluidTicks").ifPresent(list -> this.pendingFluidTickCount += list.size());
            this.regions.put(regionName, region);
            this.rawContainers.put(regionName, new RawContainer(absSize.x(), absSize.y(), absSize.z(), bits, storage, rawPalette));
        }
    }


    private final LinkedHashMap<String, RawContainer> rawContainers = new LinkedHashMap<>();

    private record RawContainer(int sizeX, int sizeY, int sizeZ, int bits, PackedLongArray storage, List<UnresolvedBlockState> rawPalette) {}

    public Metadata metadata() { return this.metadata; }
    public Map<String, Region> regions() { return this.regions; }

    public Vec3i totalSize() { return this.metadata.enclosingSize; }

    /** 注册表准备完成后统一解析原始调色板。 */
    public void materialize(BlockRegistry registry) {
        materialize(registry, io.github.litematicrender.world.VersionCompatibility.Config.DEFAULT);
    }

    public void materialize(BlockRegistry registry, io.github.litematicrender.world.VersionCompatibility.Config mappingConfig) {
        for (Map.Entry<String, RawContainer> e : this.rawContainers.entrySet()) {
            Region region = this.regions.get(e.getKey());
            if (region == null) continue;
            RawContainer raw = e.getValue();
            BlockState[] palette = new BlockState[raw.rawPalette.size()];
            for (int i = 0; i < palette.length; i++) {
                palette[i] = resolve(raw.rawPalette.get(i), registry, mappingConfig);
            }
            region.blocks = new BlockContainer(raw.sizeX(), raw.sizeY(), raw.sizeZ(), raw.bits(), raw.storage(), palette);
        }
        this.rawContainers.clear();
    }

    /** 切换跨版本方块映射策略后，利用已保存的原始调色板即时重解析。 */
    public void rematerialize(BlockRegistry registry, io.github.litematicrender.world.VersionCompatibility.Config mappingConfig) {
        if (!this.rawContainers.isEmpty()) {
            materialize(registry, mappingConfig);
            return;
        }
        for (Region region : this.regions.values()) {
            if (region.blocks == null || region.storedPalette == null || region.storedPalette.isEmpty()) continue;
            BlockState[] palette = new BlockState[region.storedPalette.size()];
            for (int i = 0; i < palette.length; i++) {
                palette[i] = resolve(region.storedPalette.get(i), registry, mappingConfig);
            }
            region.blocks = new BlockContainer(
                region.blocks.sizeX, region.blocks.sizeY, region.blocks.sizeZ,
                region.blocks.bits, region.blocks.storage, palette
            );
        }
    }

    private static BlockState resolve(UnresolvedBlockState raw, BlockRegistry registry,
                                      io.github.litematicrender.world.VersionCompatibility.Config mappingConfig) {
        var res = io.github.litematicrender.world.VersionCompatibility.resolve(raw, mappingConfig);
        BlockRegistry.BlockInfo info = registry.getOrAlias(res.effectiveId(), res.visualFallbackId());
        BlockState state = info.defaultState;
        for (Map.Entry<String, String> e : raw.properties().entrySet()) {
            state = state.tryWith(e.getKey(), adaptLegacyProperty(info, e.getKey(), e.getValue()));
        }
        return applyLegacyDefaults(raw.blockId(), state);
    }

    /** 兼容旧版墙体连接等属性命名变化。 */
    private static String adaptLegacyProperty(BlockRegistry.BlockInfo info, String key, String value) {
        var prop = info.properties.get(key);
        if (prop == null || prop.indexOf(value).isPresent()) return value;
        if ("true".equals(value) && prop.indexOf("low").isPresent()) return "low";
        if ("false".equals(value) && prop.indexOf("none").isPresent()) return "none";
        return value;
    }

    private static BlockState applyLegacyDefaults(String rawId, BlockState state) {
        return switch (rawId) {
            case "minecraft:lit_furnace", "minecraft:lit_redstone_lamp", "minecraft:lit_redstone_ore" ->
                state.tryWith("lit", "true");
            case "minecraft:unlit_redstone_torch", "minecraft:unlit_redstone_wall_torch" ->
                state.tryWith("lit", "false");
            case "minecraft:powered_repeater", "minecraft:powered_comparator" ->
                state.tryWith("powered", "true");
            case "minecraft:unpowered_repeater", "minecraft:unpowered_comparator" ->
                state.tryWith("powered", "false");
            case "minecraft:double_wooden_slab", "minecraft:double_stone_slab",
                 "minecraft:double_stone_slab2", "minecraft:purpur_double_slab" ->
                state.tryWith("type", "double");
            default -> state;
        };
    }

    /** TileEntities 的 x/y/z 已相对区域原点，不能再次扣除原点。 */
    private static Map<Long, NbtCompound> readBlockEntities(NbtCompound regionTag, Vec3i regionPos) {
        Map<Long, NbtCompound> tes = new LinkedHashMap<>();
        NbtList teList = regionTag.getList("TileEntities").orElse(null);
        if (teList != null) {
            for (NbtCompound te : teList.getCompounds()) {
                int x = te.getIntOrDefault("x", 0);
                int y = te.getIntOrDefault("y", 0);
                int z = te.getIntOrDefault("z", 0);
                tes.put(pack(x, y, z), te);
            }
        }
        return tes;
    }

    private static List<UnresolvedBlockState> readRawPalette(NbtCompound regionTag) {
        List<UnresolvedBlockState> palette = new ArrayList<>();
        NbtList paletteList = regionTag.getList("BlockStatePalette").orElse(null);
        if (paletteList != null) {
            for (NbtCompound entry : paletteList.getCompounds()) {
                palette.add(readBlockState(entry));
            }
        }
        if (palette.isEmpty()) palette.add(new UnresolvedBlockState("minecraft:air", Map.of()));
        return palette;
    }

    /** 支持传统 Name/Properties 标签和新版 blockstate 字符串。 */
    public static UnresolvedBlockState readBlockState(NbtCompound tag) {
        String inline = tag.getStringOrDefault("blockstate", null);
        if (inline != null) {
            return parseInline(inline);
        }
        String name = tag.getStringOrDefault("Name", null);
        if (name == null) {
            return new UnresolvedBlockState("minecraft:air", Map.of());
        }
        if (!name.contains(":")) name = "minecraft:" + name;
        NbtCompound propsTag = tag.getCompound("Properties").orElse(null);
        if (propsTag == null || propsTag.isEmpty()) {
            return new UnresolvedBlockState(name, Map.of());
        }
        Map<String, String> props = new LinkedHashMap<>();
        for (String key : propsTag.getKeys()) {
            String v = propsTag.getStringOrDefault(key, null);
            if (v != null) props.put(key, v);
        }
        return new UnresolvedBlockState(name, props);
    }

    private static UnresolvedBlockState parseInline(String fullId) {
        String blockId = fullId;
        Map<String, String> props = new LinkedHashMap<>();
        int bracket = fullId.indexOf('[');
        if (bracket >= 0) {
            blockId = fullId.substring(0, bracket);
            String propStr = fullId.substring(bracket + 1, fullId.length() - 1);
            for (String part : propStr.split(",")) {
                int eq = part.indexOf('=');
                if (eq > 0) props.put(part.substring(0, eq).trim(), part.substring(eq + 1).trim());
            }
        }
        return new UnresolvedBlockState(blockId, props);
    }

    public static long pack(int x, int y, int z) {
        return ((long) x & 0x3FFFFFFL) << 38 | ((long) z & 0x3FFFFFFL) << 12 | ((long) y & 0xFFFL);
    }

    public static int unpackX(long packed) { return (int) (packed >> 38); }
    public static int unpackY(long packed) { return (int) (packed << 52 >> 52); }
    public static int unpackZ(long packed) { return (int) (packed << 26 >> 38); }
}
