package io.github.litematicrender.model;

import io.github.litematicrender.model.ModelBaker.BakedModel;
import io.github.litematicrender.model.ModelBaker.Transform;
import io.github.litematicrender.model.ModelBaker.Variant;
import io.github.litematicrender.world.BlockState;

import static io.github.litematicrender.model.Quad.*;

/** 原版只提供粒子或支架模型的方块实体。UV 使用实体贴图的原始像素坐标。 */
final class BlockEntityModels {
    static final String PREFIX = "litematicrender:block_entity/";
    private static final String BLOCK = "minecraft:block/";
    private final BakedModel model;
    private final Transform transform;
    private final String sprite;
    private final float scale;

    private BlockEntityModels(BakedModel model, Transform transform, String texture, int size) {
        this.model = model;
        this.transform = transform;
        this.sprite = "minecraft:entity/" + texture;
        this.scale = 16f / size;
    }

    static boolean isContainer(String id) {
        return (id.endsWith("chest") || id.endsWith("shulker_box")) && id.startsWith(BLOCK);
    }

    static int yaw(BlockState state) {
        return switch (String.valueOf(state.getValue("facing"))) {
            case "east" -> 90;
            case "south" -> 180;
            case "west" -> 270;
            default -> 0;
        };
    }

    static Variant container(String modelId, BlockState state) {
        String name = modelId.substring(BLOCK.length());
        if (name.endsWith("shulker_box")) {
            String color = name.equals("shulker_box") ? "" : "_" + name.replace("_shulker_box", "");
            int pitch = switch (String.valueOf(state.getValue("facing"))) {
                case "up" -> 0;
                case "down" -> 180;
                default -> 90;
            };
            return new Variant(PREFIX + "shulker/shulker" + color, pitch, yaw(state), 0, false);
        }
        String texture = switch (name.replace("waxed_", "")) {
            case "ender_chest" -> "ender";
            case "trapped_chest" -> "trapped";
            case "copper_chest" -> "copper";
            case "exposed_copper_chest" -> "copper_exposed";
            case "weathered_copper_chest" -> "copper_weathered";
            case "oxidized_copper_chest" -> "copper_oxidized";
            default -> "normal";
        };
        String half = state.getValue("type");
        if (!texture.equals("ender") && ("left".equals(half) || "right".equals(half))) texture += "_" + half;
        return new Variant(PREFIX + "chest/" + texture, 0, yaw(state), 0, false);
    }

    static BakedModel bake(String id, Transform transform) {
        String texture = id.substring(PREFIX.length());
        var model = new BakedModel();
        boolean pot = texture.startsWith("decorated_pot/");
        var geometry = new BlockEntityModels(model, transform, texture, pot ? 32 : 64);
        model.particleSprite = geometry.sprite;
        if (texture.equals("player/wide/steve")) {
            geometry.headLayer(0, 0);
            geometry.headLayer(32, 0.25f);
        } else if (texture.startsWith("chest/")) geometry.chest(texture.endsWith("_left"), texture.endsWith("_right"));
        else if (texture.startsWith("shulker/")) geometry.shulker();
        else if (texture.endsWith("decorated_pot_base")) geometry.pot();
        else if (pot) geometry.face(new float[]{1, 0, 1}, new float[]{15, 16, 15}, NORTH, 2, 0, 30, 32);
        return model;
    }

    private void face(float[] from, float[] to, int side, int u, int v, int endU, int endV) {
        float[] uv = {u * scale, v * scale, endU * scale, endV * scale};
        Quad quad = ModelBaker.bakeQuad(from, to, uv, side, sprite, -1, null, transform, false, 0, false);
        int axis = side < NORTH ? 1 : side < WEST ? 2 : 0;
        boolean boundary = (side & 1) == 0 ? from[axis] == 0 : to[axis] == 16;
        if (boundary) model.addCulled(quad.face, quad);
        else model.addUnculled(quad);
    }

    // 实体立方体的四个侧面依次横向展开。箱体的正面在纹理末端，双箱省略接合面。
    private void sides(float[] from, float[] to, int width, int depth, int v, int endV, boolean chest, int seam) {
        int[] order = chest ? new int[]{EAST, SOUTH, WEST, NORTH} : new int[]{EAST, NORTH, WEST, SOUTH};
        int u = 0;
        for (int side : order) {
            int endU = u + (side == EAST || side == WEST ? depth : width);
            if (side != seam) face(from, to, side, chest ? endU : u, v, chest ? u : endU, endV);
            u = endU;
        }
    }

    private void chest(boolean left, boolean right) {
        int min = right ? 0 : 1, max = left ? 16 : 15, width = max - min;
        int seam = left ? EAST : right ? WEST : NO_FACE;
        // 合盖时下半箱露出 9 格，对应原版 64px 贴图的第 33 至 41 行。
        float[] floor = {min, 0, 1}, split = {max, 9, 15};
        sides(floor, split, width, 14, 42, 33, true, seam);
        face(floor, split, DOWN, 14 + width, 19, 14, 33);
        float[] rim = {min, 9, 1}, lid = {max, 14, 15};
        sides(rim, lid, width, 14, 19, 14, true, seam);
        face(rim, lid, UP, 14 + width * 2, 0, 14 + width, 14);

        float[] latch = {left ? 15 : right ? 0 : 7, 7, 0}, tip = {left ? 16 : right ? 1 : 9, 11, 1};
        int size = left || right ? 1 : 2;
        face(latch, tip, NORTH, 2 + size * 2, 5, 2 + size, 1);
        if (!left) face(latch, tip, EAST, 1, 5, 0, 1);
        if (!right) face(latch, tip, WEST, size + 2, 5, size + 1, 1);
        face(latch, tip, UP, 1 + size * 2, 0, 1 + size, 1);
        face(latch, tip, DOWN, 1 + size, 0, 1, 1);
    }

    private void headLayer(int u, float padding) {
        float[] from = {4 - padding, -padding, 4 - padding};
        float[] to = {12 + padding, 8 + padding, 12 + padding};
        face(from, to, UP, u + 8, 0, u + 16, 8);
        face(from, to, DOWN, u + 16, 0, u + 24, 8);
        for (int side : new int[]{WEST, NORTH, EAST, SOUTH}) {
            face(from, to, side, u, 8, u + 8, 16);
            u += 8;
        }
    }

    private void shulker() {
        // 盖沿与底座的透明像素互补，两者必须重叠 4 格。
        float[] bottom = {0, 0, 0}, base = {16, 8, 16};
        sides(bottom, base, 16, 16, 44, 52, false, NO_FACE);
        face(bottom, base, DOWN, 32, 28, 48, 44);
        float[] rim = {0, 4, 0}, lid = {16, 16, 16};
        sides(rim, lid, 16, 16, 16, 28, false, NO_FACE);
        face(rim, lid, UP, 16, 0, 32, 16);
    }

    static void addBell(BakedModel model, Transform transform) {
        var bell = new BlockEntityModels(model, transform, "bell/bell_body", 32);
        float[] body = {5, 6, 5}, top = {11, 13, 11};
        bell.sides(body, top, 6, 6, 13, 6, true, NO_FACE);
        bell.face(body, top, UP, 12, 6, 6, 0);
        float[] base = {4, 4, 4}, rim = {12, 6, 12};
        bell.sides(base, rim, 8, 8, 23, 21, true, NO_FACE);
        bell.face(base, rim, UP, 16, 21, 8, 13);
        bell.face(base, rim, DOWN, 24, 21, 16, 13);
    }

    private void pot() {
        float[] base = {1, 0, 1}, top = {15, 16, 15};
        face(base, top, UP, 14, 13, 28, 27);
        face(base, top, DOWN, 0, 13, 14, 27);
        sides(new float[]{5, 16, 5}, new float[]{11, 17, 11}, 6, 6, 11, 12, false, NO_FACE);
        float[] neck = {4, 17, 4}, rim = {12, 20, 12};
        sides(neck, rim, 8, 8, 8, 11, false, NO_FACE);
        face(neck, rim, UP, 8, 0, 16, 8);
        face(neck, rim, DOWN, 16, 0, 24, 8);
    }
}
