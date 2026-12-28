package io.github.litematicrender.render.raster;

/** 视角旋转与正交投影；矩阵顺序与 WikiRenderer 和 quickcraft 的相机逻辑一致。 */
public final class Camera {
    public float rotationDeg = 45f;
    public float slantDeg = 30f;
    public float zoom = 1.0f;
    public float offsetX = 0, offsetY = 0;
    /** 映射到屏幕中心的世界坐标。 */
    public double centerX = 0, centerY = 0, centerZ = 0;

    public double m00,m01,m02,m10,m11,m12,m20,m21,m22;

    public void update() {
        double yaw = Math.toRadians(this.rotationDeg);
        double pitch = Math.toRadians(this.slantDeg);
        double cy = Math.cos(yaw), sy = Math.sin(yaw);
        double cp = Math.cos(pitch), sp = Math.sin(pitch);

        // 世界向上先保持为视图向上，再由光栅化阶段转换为屏幕坐标。

        double m00 = cy,       m01 = 0,  m02 = sy;
        double m10 = sp * sy,  m11 = cp, m12 = -sp * cy;
        double m20 = -cp * sy, m21 = sp, m22 = cp * cy;
        this.m00=m00;this.m01=m01;this.m02=m02;this.m10=m10;this.m11=m11;this.m12=m12;
        this.m20=m20;this.m21=m21;this.m22=m22;
    }


    public void toView(double x, double y, double z, double[] out) {
        double wx = x - this.centerX, wy = y - this.centerY, wz = z - this.centerZ;
        out[0] = this.m00 * wx + this.m01 * wy + this.m02 * wz;
        out[1] = this.m10 * wx + this.m11 * wy + this.m12 * wz;
        out[2] = this.m20 * wx + this.m21 * wy + this.m22 * wz;
    }

    /** 视图空间深度越大，越靠近观察者。 */
    public double viewDepth(double x, double y, double z) {
        double wx = x - this.centerX, wy = y - this.centerY, wz = z - this.centerZ;
        return this.m20 * wx + this.m21 * wy + this.m22 * wz;
    }

    /** Bits 0..5 follow SceneMesh.MeshQuad.cardinalFace; near-edge cases stay enabled for exact area culling. */
    public int visibleFaceMask() {
        int mask=0;
        if(-m21>=-1e-5)mask|=1;
        if(m21>=-1e-5)mask|=2;
        if(-m22>=-1e-5)mask|=4;
        if(m22>=-1e-5)mask|=8;
        if(-m20>=-1e-5)mask|=16;
        if(m20>=-1e-5)mask|=32;
        return mask;
    }


    public void presetIsometric() {
        this.slantDeg = 35.264f;
        this.rotationDeg = 45f;
    }

    public void presetDimetric() {
        this.slantDeg = 30f;
        this.rotationDeg = 45f;
    }
}
