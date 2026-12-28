package io.github.litematicrender.render.raster;

import io.github.litematicrender.render.Image;
import io.github.litematicrender.render.SpriteAtlas;

/** 软件光栅化：不透明面进行深度测试和写入，半透明面从后向前混合且不写深度。 */
public final class Rasterizer {
    private static final ThreadLocal<float[]> DEPTH_BUFFER=ThreadLocal.withInitial(()->new float[0]);
    public final Image color;
    public final float[] depth;
    public final Camera camera;
    private final SpriteAtlas atlas;
    public final int fullWidth, fullHeight, tileWidth;
    public int tileX0, tileY0, tileHeight;
    public boolean writeColor=true;
    public double[] selectionMin,selectionMax;
    public int selectionPass;
    private final int colorOffset;
    private String preparedSpriteId;
    private SpriteAtlas.Entry preparedEntry;
    private int preparedAtlasVersion;

    public Rasterizer(int width, int height, Camera camera, SpriteAtlas atlas) {
        this(width, height, 0, 0, width, height, camera, atlas);
    }

    public Rasterizer(int fullWidth, int fullHeight, int tileX0, int tileY0,
                      int tileWidth, int tileHeight, Camera camera, SpriteAtlas atlas) {
        this(fullWidth,fullHeight,tileX0,tileY0,tileWidth,tileHeight,camera,atlas,true,false);
    }

    /** Compatibility overload; the boolean is ignored and depth is always initialized for external callers. */
    @Deprecated
    public Rasterizer(int fullWidth,int fullHeight,int tileX0,int tileY0,int tileWidth,int tileHeight,
                      Camera camera,SpriteAtlas atlas,boolean initializeDepth) {
        this(fullWidth,fullHeight,tileX0,tileY0,tileWidth,tileHeight,camera,atlas,true,false);
    }

    private Rasterizer(int fullWidth,int fullHeight,int tileX0,int tileY0,int tileWidth,int tileHeight,
                       Camera camera,SpriteAtlas atlas,boolean initializeDepth,boolean internal) {
        this(new Image(tileWidth,tileHeight),0,internal?reusableDepth(tileWidth*tileHeight):new float[tileWidth*tileHeight],
            fullWidth,fullHeight,tileX0,tileY0,tileWidth,tileHeight,camera,atlas,initializeDepth);
    }

    private Rasterizer(Image target,int colorOffset,float[] depth,int fullWidth,int fullHeight,int tileX0,int tileY0,
                       int tileWidth,int tileHeight,Camera camera,SpriteAtlas atlas,boolean initializeDepth) {
        this.fullWidth = fullWidth;
        this.fullHeight = fullHeight;
        this.tileX0 = tileX0;
        this.tileY0 = tileY0;
        this.tileWidth = tileWidth;
        this.tileHeight = tileHeight;
        this.color=target;this.colorOffset=colorOffset;this.depth=depth;
        if (initializeDepth) java.util.Arrays.fill(this.depth, Float.NEGATIVE_INFINITY);
        this.camera = camera;
        this.atlas = atlas;
    }

    /** Internal renderer paths immediately clear this raster before drawing. */
    public static Rasterizer clearedOnUse(int fullWidth,int fullHeight,int tileX0,int tileY0,int tileWidth,int tileHeight,
                                          Camera camera,SpriteAtlas atlas) {
        return new Rasterizer(fullWidth,fullHeight,tileX0,tileY0,tileWidth,tileHeight,camera,atlas,false,true);
    }

    /** Bind a disjoint horizontal band directly to a shared output; depth is reused per worker thread. */
    public static Rasterizer sharedTarget(Image target,int bandY,int activeHeight,Camera camera,SpriteAtlas atlas) {
        int needed=target.width*activeHeight;float[] depth=reusableDepth(needed);
        return new Rasterizer(target,bandY*target.width,depth,target.width,target.height,0,bandY,target.width,activeHeight,camera,atlas,false);
    }

    private static float[] reusableDepth(int needed) {
        float[] depth=DEPTH_BUFFER.get();if(depth.length<needed){depth=new float[needed];DEPTH_BUFFER.set(depth);}return depth;
    }

    /** Legacy projection record retained for callers of the pre-SoA API. */
    @Deprecated
    public static final class ProjectedQuad {
        public final double sx0,sy0,sx1,sy1,sx2,sy2,sx3,sy3,vz0,vz1,vz2,vz3;
        private SpriteAtlas.Entry entry;
        private boolean entryResolved;
        private ProjectedQuad(double[] p) {
            sx0=p[0];sy0=p[1];sx1=p[2];sy1=p[3];sx2=p[4];sy2=p[5];sx3=p[6];sy3=p[7];
            vz0=p[8];vz1=p[9];vz2=p[10];vz3=p[11];
        }
    }

    public void reposition(int tileX0, int tileY0, int activeHeight) {
        this.tileX0 = tileX0;
        this.tileY0 = tileY0;
        this.tileHeight = Math.max(0, Math.min(this.color.height, activeHeight));
    }

    public void clear(int argb) {
        int count = this.tileWidth * this.tileHeight;
        int[] pixels=this.color.pixels();
        for(int y=0;y<this.tileHeight;y++)java.util.Arrays.fill(pixels,this.colorOffset+y*this.color.width,this.colorOffset+y*this.color.width+this.tileWidth,argb);
        java.util.Arrays.fill(this.depth, 0, count, Float.NEGATIVE_INFINITY);
    }

    public void clearDepth(){java.util.Arrays.fill(this.depth,0,this.tileWidth*this.tileHeight,Float.NEGATIVE_INFINITY);}

    public SpriteAtlas.Entry atlasEntry(String spriteId) { return atlas.existingEntry(spriteId); }
    public SpriteAtlas atlas(){return atlas;}
    public void prepareQuad(io.github.litematicrender.render.scene.SceneMesh.MeshQuad q) {
        this.preparedSpriteId=q.spriteId;this.preparedEntry=q.atlasEntry(this.atlas);this.preparedAtlasVersion=this.atlas.version();
    }
    private boolean qCachedMatches(String spriteId){return spriteId!=null&&spriteId.equals(preparedSpriteId)&&preparedAtlasVersion==atlas.version();}

    /** Project/cull a face into render-local primitive buffers without allocating per face. */
    public int projectBandRangePrimitive(io.github.litematicrender.render.scene.SceneMesh.MeshQuad q,
                                       int bandHeight,int bandCount,int[] outBandRange,
                                       double[] projection,int projectionOffset,int[] bounds,int boundsOffset) {
        return projectBandRangePrimitive(q,bandHeight,bandCount,outBandRange,projection,projectionOffset,bounds,boundsOffset,63);
    }

    public int projectBandRangePrimitive(io.github.litematicrender.render.scene.SceneMesh.MeshQuad q,
                                       int bandHeight,int bandCount,int[] outBandRange,
                                       double[] projection,int projectionOffset,int[] bounds,int boundsOffset,int visibleFaceMask) {
        outBandRange[0]=outBandRange[1]=-1;
        if(q.cardinalFace>=0&&(visibleFaceMask&(1<<q.cardinalFace))==0) {
            double facing=switch(q.cardinalFace) {
                case 0 -> -camera.m21;
                case 1 -> camera.m21;
                case 2 -> -camera.m22;
                case 3 -> camera.m22;
                case 4 -> -camera.m20;
                case 5 -> camera.m20;
                default -> 0;
            };
            if(facing*q.cardinalNormalMagnitude<-1e-5)return 0;
        }
        Camera cam=this.camera;
        double wx0=q.x0-cam.centerX,wy0=q.y0-cam.centerY,wz0=q.z0-cam.centerZ;
        double wx1=q.x1-cam.centerX,wy1=q.y1-cam.centerY,wz1=q.z1-cam.centerZ;
        double wx2=q.x2-cam.centerX,wy2=q.y2-cam.centerY,wz2=q.z2-cam.centerZ;
        double wx3=q.x3-cam.centerX,wy3=q.y3-cam.centerY,wz3=q.z3-cam.centerZ;
        double vx0=cam.m00*wx0+cam.m01*wy0+cam.m02*wz0,vy0=cam.m10*wx0+cam.m11*wy0+cam.m12*wz0,vz0=cam.m20*wx0+cam.m21*wy0+cam.m22*wz0;
        double vx1=cam.m00*wx1+cam.m01*wy1+cam.m02*wz1,vy1=cam.m10*wx1+cam.m11*wy1+cam.m12*wz1,vz1=cam.m20*wx1+cam.m21*wy1+cam.m22*wz1;
        double vx2=cam.m00*wx2+cam.m01*wy2+cam.m02*wz2,vy2=cam.m10*wx2+cam.m11*wy2+cam.m12*wz2,vz2=cam.m20*wx2+cam.m21*wy2+cam.m22*wz2;
        double vx3=cam.m00*wx3+cam.m01*wy3+cam.m02*wz3,vy3=cam.m10*wx3+cam.m11*wy3+cam.m12*wz3,vz3=cam.m20*wx3+cam.m21*wy3+cam.m22*wz3;
        double cx=this.fullWidth/2.0+cam.offsetX,cy=this.fullHeight/2.0+cam.offsetY,z=cam.zoom;
        double sx0=cx+vx0*z,sy0=cy-vy0*z,sx1=cx+vx1*z,sy1=cy-vy1*z;
        double sx2=cx+vx2*z,sy2=cy-vy2*z,sx3=cx+vx3*z,sy3=cy-vy3*z;
        double minX=Math.min(Math.min(sx0,sx1),Math.min(sx2,sx3));
        double maxX=Math.max(Math.max(sx0,sx1),Math.max(sx2,sx3));
        double minY=Math.min(Math.min(sy0,sy1),Math.min(sy2,sy3));
        double maxY=Math.max(Math.max(sy0,sy1),Math.max(sy2,sy3));
        int x0=Math.max(0,(int)Math.floor(minX)),x1=Math.min(this.fullWidth-1,(int)Math.ceil(maxX));
        int y0=Math.max(0,(int)Math.floor(minY)),y1=Math.min(this.fullHeight-1,(int)Math.ceil(maxY));
        if(x1<x0||y1<y0)return 0;
        double d1=(sy1-sy2)*(sx0-sx2)+(sx2-sx1)*(sy0-sy2);
        double d2=(sy2-sy3)*(sx0-sx3)+(sx3-sx2)*(sy0-sy3);
        if(Math.abs(d1)<1e-9&&Math.abs(d2)<1e-9)return 0;
        if(!q.doubleSided&&((sx1-sx0)*(sy2-sy0)-(sy1-sy0)*(sx2-sx0))>=0)return 0;
        outBandRange[0]=Math.max(0,Math.min(bandCount-1,y0/bandHeight));
        outBandRange[1]=Math.max(outBandRange[0],Math.min(bandCount-1,y1/bandHeight));
        int o=projectionOffset;
        projection[o]=sx0;projection[o+1]=sy0;projection[o+2]=sx1;projection[o+3]=sy1;
        projection[o+4]=sx2;projection[o+5]=sy2;projection[o+6]=sx3;projection[o+7]=sy3;
        projection[o+8]=vz0;projection[o+9]=vz1;projection[o+10]=vz2;projection[o+11]=vz3;
        o=boundsOffset;bounds[o]=x0;bounds[o+1]=x1;bounds[o+2]=y0;bounds[o+3]=y1;
        return 2;
    }

    private final double[] V0 = new double[3];
    private final double[] V1 = new double[3];
    private final double[] V2 = new double[3];
    private final double[] V3 = new double[3];
    private final double[] projectionScratch=new double[12];
    private final int[] boundsScratch=new int[4];

    /** Compatibility helper; returns whether the visible quad intersects the image. */
    public boolean projectBandRange(io.github.litematicrender.render.scene.SceneMesh.MeshQuad q,
                                    int bandHeight,int bandCount,int[] outBandRange) {
        return projectBandRangePrimitive(q,bandHeight,bandCount,outBandRange,projectionScratch,0,boundsScratch,0)!=0;
    }

    /** Legacy object-returning projection API; the renderer uses the primitive method above. */
    @Deprecated
    public ProjectedQuad projectForBandRange(io.github.litematicrender.render.scene.SceneMesh.MeshQuad q,
                                             int bandHeight,int bandCount,int[] outBandRange) {
        int kind=projectBandRangePrimitive(q,bandHeight,bandCount,outBandRange,projectionScratch,0,boundsScratch,0);
        return kind==2?new ProjectedQuad(projectionScratch):null;
    }

    @Deprecated
    public void resolveSpriteEntry(ProjectedQuad projected,String spriteId) {
        if(projected!=null&&spriteId!=null){var entry=atlas.existingEntry(spriteId);if(entry!=null){projected.entry=entry;projected.entryResolved=true;}}
    }

    /** AO 为各顶点的环境光遮蔽；半透明面只做混合，不写深度。 */
    public void drawQuad(double wx0, double wy0, double wz0,
                         double wx1, double wy1, double wz1,
                         double wx2, double wy2, double wz2,
                         double wx3, double wy3, double wz3,
                         float u0, float v0, float u1, float v1, float u2, float v2, float u3, float v3,
                         String spriteId, int rgb, float tintR, float tintG, float tintB,
                         float shade, float[] ao, boolean translucent) {
        drawQuad(wx0, wy0, wz0, wx1, wy1, wz1, wx2, wy2, wz2, wx3, wy3, wz3,
            u0, v0, u1, v1, u2, v2, u3, v3, spriteId, rgb, null, tintR, tintG, tintB,
            shade, ao, translucent);
    }


    public void drawQuad(double wx0, double wy0, double wz0,
                         double wx1, double wy1, double wz1,
                         double wx2, double wy2, double wz2,
                         double wx3, double wy3, double wz3,
                         float u0, float v0, float u1, float v1, float u2, float v2, float u3, float v3,
                         String spriteId, int rgb, Image direct, float tintR, float tintG, float tintB,
                         float shade, float[] ao, boolean translucent) {
        drawQuad(wx0, wy0, wz0, wx1, wy1, wz1, wx2, wy2, wz2, wx3, wy3, wz3,
            u0, v0, u1, v1, u2, v2, u3, v3, spriteId, rgb, direct, tintR, tintG, tintB,
            shade, ao, translucent, false);
    }


    public void drawQuad(double wx0, double wy0, double wz0,
                         double wx1, double wy1, double wz1,
                         double wx2, double wy2, double wz2,
                         double wx3, double wy3, double wz3,
                         float u0, float v0, float u1, float v1, float u2, float v2, float u3, float v3,
                         String spriteId, int rgb, Image direct, float tintR, float tintG, float tintB,
                         float shade, float[] ao, boolean translucent, boolean doubleSided) {
        drawQuad(wx0,wy0,wz0,wx1,wy1,wz1,wx2,wy2,wz2,wx3,wy3,wz3,
            u0,v0,u1,v1,u2,v2,u3,v3,spriteId,rgb,direct,tintR,tintG,tintB,shade,ao,translucent,doubleSided,null,null,0,null,0,null,1f);
    }
    public void drawQuad(double wx0,double wy0,double wz0,double wx1,double wy1,double wz1,
            double wx2,double wy2,double wz2,double wx3,double wy3,double wz3,
            float u0,float v0,float u1,float v1,float u2,float v2,float u3,float v3,
            String spriteId,int rgb,Image direct,float tintR,float tintG,float tintB,
            float shade,float[] ao,boolean translucent,boolean doubleSided,int[] vertexColors) {
        drawQuad(wx0,wy0,wz0,wx1,wy1,wz1,wx2,wy2,wz2,wx3,wy3,wz3,
            u0,v0,u1,v1,u2,v2,u3,v3,spriteId,rgb,direct,tintR,tintG,tintB,shade,ao,translucent,doubleSided,
            vertexColors,null,0,null,0,null,1f);
    }
    public void drawQuad(double wx0,double wy0,double wz0,double wx1,double wy1,double wz1,
            double wx2,double wy2,double wz2,double wx3,double wy3,double wz3,
            float u0,float v0,float u1,float v1,float u2,float v2,float u3,float v3,
            String spriteId,int rgb,Image direct,float tintR,float tintG,float tintB,
            float shade,float[] ao,boolean translucent,boolean doubleSided,int[] vertexColors,float vertexColorScale) {
        drawQuad(wx0,wy0,wz0,wx1,wy1,wz1,wx2,wy2,wz2,wx3,wy3,wz3,
            u0,v0,u1,v1,u2,v2,u3,v3,spriteId,rgb,direct,tintR,tintG,tintB,shade,ao,translucent,doubleSided,
            vertexColors,null,0,null,0,null,vertexColorScale);
    }

    public void drawQuadProjected(double wx0,double wy0,double wz0,double wx1,double wy1,double wz1,
            double wx2,double wy2,double wz2,double wx3,double wy3,double wz3,
            float u0,float v0,float u1,float v1,float u2,float v2,float u3,float v3,
            String spriteId,int rgb,Image direct,float tintR,float tintG,float tintB,
            float shade,float[] ao,boolean translucent,boolean doubleSided,int[] vertexColors,
            double[] projection,int projectionOffset,int[] bounds,int boundsOffset,SpriteAtlas.Entry cachedEntry,float vertexColorScale) {
        drawQuad(wx0,wy0,wz0,wx1,wy1,wz1,wx2,wy2,wz2,wx3,wy3,wz3,
            u0,v0,u1,v1,u2,v2,u3,v3,spriteId,rgb,direct,tintR,tintG,tintB,shade,ao,translucent,doubleSided,
            vertexColors,projection,projectionOffset,bounds,boundsOffset,cachedEntry,vertexColorScale);
    }

    /** Legacy object projection overload; retained for binary/source compatibility. */
    @Deprecated
    public void drawQuadProjected(double wx0,double wy0,double wz0,double wx1,double wy1,double wz1,
            double wx2,double wy2,double wz2,double wx3,double wy3,double wz3,
            float u0,float v0,float u1,float v1,float u2,float v2,float u3,float v3,
            String spriteId,int rgb,Image direct,float tintR,float tintG,float tintB,
            float shade,float[] ao,boolean translucent,boolean doubleSided,int[] vertexColors,ProjectedQuad projected) {
        if(projected==null){
            drawQuad(wx0,wy0,wz0,wx1,wy1,wz1,wx2,wy2,wz2,wx3,wy3,wz3,u0,v0,u1,v1,u2,v2,u3,v3,
                spriteId,rgb,direct,tintR,tintG,tintB,shade,ao,translucent,doubleSided,vertexColors);
            return;
        }
        projectionScratch[0]=projected.sx0;projectionScratch[1]=projected.sy0;projectionScratch[2]=projected.sx1;projectionScratch[3]=projected.sy1;
        projectionScratch[4]=projected.sx2;projectionScratch[5]=projected.sy2;projectionScratch[6]=projected.sx3;projectionScratch[7]=projected.sy3;
        projectionScratch[8]=projected.vz0;projectionScratch[9]=projected.vz1;projectionScratch[10]=projected.vz2;projectionScratch[11]=projected.vz3;
        boundsScratch[0]=0;boundsScratch[1]=fullWidth-1;boundsScratch[2]=0;boundsScratch[3]=fullHeight-1;
        drawQuadProjected(wx0,wy0,wz0,wx1,wy1,wz1,wx2,wy2,wz2,wx3,wy3,wz3,u0,v0,u1,v1,u2,v2,u3,v3,
            spriteId,rgb,direct,tintR,tintG,tintB,shade,ao,translucent,doubleSided,vertexColors,
            projectionScratch,0,boundsScratch,0,projected.entryResolved?projected.entry:null,1f);
    }

    private void drawQuad(double wx0,double wy0,double wz0,double wx1,double wy1,double wz1,
            double wx2,double wy2,double wz2,double wx3,double wy3,double wz3,
            float u0,float v0,float u1,float v1,float u2,float v2,float u3,float v3,
            String spriteId,int rgb,Image direct,float tintR,float tintG,float tintB,
            float shade,float[] ao,boolean translucent,boolean doubleSided,int[] vertexColors,
            double[] projection,int projectionOffset,int[] bounds,int boundsOffset,SpriteAtlas.Entry cachedEntry,float vertexColorScale) {
        int color0=vertexColors==null?0:scaleVertexColor(vertexColors[0],vertexColorScale);
        int color1=vertexColors==null?0:scaleVertexColor(vertexColors[1],vertexColorScale);
        int color2=vertexColors==null?0:scaleVertexColor(vertexColors[2],vertexColorScale);
        int color3=vertexColors==null?0:scaleVertexColor(vertexColors[3],vertexColorScale);
        if(selectionPass==2)translucent=true;
        double biasX=0,biasY=0,biasZ=0;
        if(selectionPass!=0){double ax=wx1-wx0,ay=wy1-wy0,az=wz1-wz0,bx=wx2-wx0,by=wy2-wy0,bz=wz2-wz0;
            biasX=ay*bz-az*by;biasY=az*bx-ax*bz;biasZ=ax*by-ay*bx;double size=Math.max(1e-9,Math.sqrt(biasX*biasX+biasY*biasY+biasZ*biasZ));biasX*=.001/size;biasY*=.001/size;biasZ*=.001/size;}
        Camera cam = this.camera;
        double sx0,sy0,sx1,sy1,sx2,sy2,sx3,sy3;
        if(projection==null) {
            double ax=wx0-cam.centerX,ay=wy0-cam.centerY,az=wz0-cam.centerZ;
            double bx=wx1-cam.centerX,by=wy1-cam.centerY,bz=wz1-cam.centerZ;
            double cxw=wx2-cam.centerX,cyw=wy2-cam.centerY,czw=wz2-cam.centerZ;
            double dx=wx3-cam.centerX,dy=wy3-cam.centerY,dz=wz3-cam.centerZ;
            V0[0]=cam.m00*ax+cam.m01*ay+cam.m02*az;V0[1]=cam.m10*ax+cam.m11*ay+cam.m12*az;V0[2]=cam.m20*ax+cam.m21*ay+cam.m22*az;
            V1[0]=cam.m00*bx+cam.m01*by+cam.m02*bz;V1[1]=cam.m10*bx+cam.m11*by+cam.m12*bz;V1[2]=cam.m20*bx+cam.m21*by+cam.m22*bz;
            V2[0]=cam.m00*cxw+cam.m01*cyw+cam.m02*czw;V2[1]=cam.m10*cxw+cam.m11*cyw+cam.m12*czw;V2[2]=cam.m20*cxw+cam.m21*cyw+cam.m22*czw;
            V3[0]=cam.m00*dx+cam.m01*dy+cam.m02*dz;V3[1]=cam.m10*dx+cam.m11*dy+cam.m12*dz;V3[2]=cam.m20*dx+cam.m21*dy+cam.m22*dz;
            double cx=this.fullWidth/2.0+cam.offsetX,cy=this.fullHeight/2.0+cam.offsetY,z=cam.zoom;
            sx0=cx+V0[0]*z;sy0=cy-V0[1]*z;sx1=cx+V1[0]*z;sy1=cy-V1[1]*z;
            sx2=cx+V2[0]*z;sy2=cy-V2[1]*z;sx3=cx+V3[0]*z;sy3=cy-V3[1]*z;
        } else {
            sx0=projection[projectionOffset];sy0=projection[projectionOffset+1];
            sx1=projection[projectionOffset+2];sy1=projection[projectionOffset+3];
            sx2=projection[projectionOffset+4];sy2=projection[projectionOffset+5];
            sx3=projection[projectionOffset+6];sy3=projection[projectionOffset+7];
            V0[2]=projection[projectionOffset+8];V1[2]=projection[projectionOffset+9];
            V2[2]=projection[projectionOffset+10];V3[2]=projection[projectionOffset+11];
        }

        Image atlasImg = direct != null ? direct : (spriteId != null ? this.atlas.stitched : null);
        SpriteAtlas.Entry entry = null;
        if (direct == null && atlasImg != null) {
            if(cachedEntry!=null)entry=cachedEntry;
            else if(qCachedMatches(spriteId))entry=this.preparedEntry;
            else entry=this.atlas.getOrMissingEntry(spriteId);
        }

        int x0,x1,y0,y1;
        if(projection==null) {
            double minX=Math.min(Math.min(sx0,sx1),Math.min(sx2,sx3)),maxX=Math.max(Math.max(sx0,sx1),Math.max(sx2,sx3));
            double minY=Math.min(Math.min(sy0,sy1),Math.min(sy2,sy3)),maxY=Math.max(Math.max(sy0,sy1),Math.max(sy2,sy3));
            x0=Math.max(this.tileX0,(int)Math.floor(minX));x1=Math.min(this.tileX0+this.tileWidth-1,(int)Math.ceil(maxX));
            y0=Math.max(this.tileY0,(int)Math.floor(minY));y1=Math.min(this.tileY0+this.tileHeight-1,(int)Math.ceil(maxY));
        } else {
            x0=Math.max(this.tileX0,bounds[boundsOffset]);x1=Math.min(this.tileX0+this.tileWidth-1,bounds[boundsOffset+1]);
            y0=Math.max(this.tileY0,bounds[boundsOffset+2]);y1=Math.min(this.tileY0+this.tileHeight-1,bounds[boundsOffset+3]);
        }
        if (x1 < x0 || y1 < y0) return;

        double d1=(sy1-sy2)*(sx0-sx2)+(sx2-sx1)*(sy0-sy2);
        double d2=(sy2-sy3)*(sx0-sx3)+(sx3-sx2)*(sy0-sy3);
        boolean triangle1=Math.abs(d1)>=1e-9,triangle2=Math.abs(d2)>=1e-9;
        if (!triangle1 && !triangle2) return;

        // 按投影绕序剔除背面，双面植物和火把侧面例外，遵循原版 withCull 语义。


        if (!doubleSided&&projection==null) {
            double area = (sx1 - sx0) * (sy2 - sy0) - (sy1 - sy0) * (sx2 - sx0);
            if (area >= 0) return;
        }

        int[] px = this.color.pixels();
        float[] dep = this.depth;
        double invD1 = triangle1 ? 1.0 / d1 : 0.0;
        double a0 = (sy1 - sy2) * invD1, b0 = (sx2 - sx1) * invD1;
        double a1 = (sy2 - sy0) * invD1, b1 = (sx0 - sx2) * invD1;
        double invD2 = triangle2 ? 1.0 / d2 : 0.0;
        double ma0 = (sy2 - sy3) * invD2, mb0 = (sx3 - sx2) * invD2;
        double ma1 = (sy3 - sy0) * invD2, mb1 = (sx0 - sx3) * invD2;
        boolean hasAo = ao != null;
        double ao0 = hasAo ? ao[0] : 0.0, ao1 = hasAo ? ao[1] : 0.0, ao2 = hasAo ? ao[2] : 0.0, ao3 = hasAo ? ao[3] : 0.0;
        int[] atlasPixels = atlasImg != null ? atlasImg.pixels() : null;
        int atlasW = atlasImg != null ? atlasImg.width : 0, atlasH = atlasImg != null ? atlasImg.height : 0;
        int epx = entry != null ? entry.pixelX : 0, epy = entry != null ? entry.pixelY : 0;
        int efw = entry != null ? entry.contents.frameWidth : 0, efh = entry != null ? entry.contents.frameHeight : 0;
        if(!translucent&&selectionPass==0&&writeColor&&direct==null&&entry!=null&&entry.fullyOpaque&&atlasPixels!=null) {
            if(vertexColors!=null)drawOpaqueVertexColorAtlasQuad(px,dep,atlasPixels,atlasW,epx,epy,efw,efh,x0,x1,y0,y1,
                sx0,sy0,sx1,sy1,sx2,sy2,sx3,sy3,V0[2],V1[2],V2[2],V3[2],u0,v0,u1,v1,u2,v2,u3,v3,
                color0,color1,color2,color3,d1,d2);
            else drawOpaqueAtlasQuad(px,dep,atlasPixels,atlasW,epx,epy,efw,efh,x0,x1,y0,y1,
                sx0,sy0,sx1,sy1,sx2,sy2,sx3,sy3,V0[2],V1[2],V2[2],V3[2],u0,v0,u1,v1,u2,v2,u3,v3,
                tintR,tintG,tintB,shade,ao,d1,d2);
            return;
        }

        for (int y = y0; y <= y1; y++) {
            double pys = y + 0.5;
            double l0Row = b0 * (pys - sy2), l1Row = b1 * (pys - sy2);
            double m0Row = mb0 * (pys - sy3), m1Row = mb1 * (pys - sy3);
            int rowBase=(y-this.tileY0)*this.tileWidth-this.tileX0;
            int rowStart=x0,rowEnd=x1;
            if(x1-x0>6) {
                rowStart=Integer.MAX_VALUE;rowEnd=Integer.MIN_VALUE;
                if(triangle1){long span=triangleSpan(x0,x1,a0,a0*(.5-sx2)+l0Row,a1,a1*(.5-sx2)+l1Row);if(span>=0){rowStart=(int)(span>>32);rowEnd=(int)span;}}
                if(triangle2){long span=triangleSpan(x0,x1,ma0,ma0*(.5-sx3)+m0Row,ma1,ma1*(.5-sx3)+m1Row);if(span>=0){rowStart=Math.min(rowStart,(int)(span>>32));rowEnd=Math.max(rowEnd,(int)span);}}
            }
            if(rowStart>rowEnd)continue;
            for (int x = rowStart; x <= rowEnd; x++) {
                double pxs = x + 0.5;
                double uFrac, vFrac, vz;
                float vShade;
                double weight0,weight1,weight2;int corner1,corner2;
                int idx;

                double dx1 = pxs - sx2;
                double l0 = a0 * dx1 + l0Row;
                double l1 = a1 * dx1 + l1Row;
                double l2 = 1 - l0 - l1;
                if (triangle1 && l0 >= -1e-7 && l1 >= -1e-7 && l2 >= -1e-7) {
                    vz = l0 * V0[2] + l1 * V1[2] + l2 * V2[2];
                    idx = rowBase+x;
                    if (!translucent && (float) vz < dep[idx]) continue;
                    if (translucent && vz < dep[idx]) continue;
                    uFrac = l0 * u0 + l1 * u1 + l2 * u2;
                    vFrac = l0 * v0 + l1 * v1 + l2 * v2;
                    vShade = !hasAo ? shade : (float) (l0 * ao0 + l1 * ao1 + l2 * ao2) * shade;
                    weight0=l0;weight1=l1;weight2=l2;corner1=1;corner2=2;
                } else {
                    if(!triangle2)continue;
                    double dx2 = pxs - sx3;
                    double m0 = ma0 * dx2 + m0Row;
                    double m1 = ma1 * dx2 + m1Row;
                    double m2 = 1 - m0 - m1;
                    if (!(m0 >= -1e-7 && m1 >= -1e-7 && m2 >= -1e-7)) continue;
                    vz = m0 * V0[2] + m1 * V2[2] + m2 * V3[2];
                    idx = rowBase+x;
                    if (!translucent && (float) vz < dep[idx]) continue;
                    if (translucent && vz < dep[idx]) continue;
                    uFrac = m0 * u0 + m1 * u2 + m2 * u3;
                    vFrac = m0 * v0 + m1 * v2 + m2 * v3;
                    vShade = !hasAo ? shade : (float) (m0 * ao0 + m1 * ao2 + m2 * ao3) * shade;
                    weight0=m0;weight1=m1;weight2=m2;corner1=2;corner2=3;
                }
                if(selectionPass!=0){
                    double wx=weight0*wx0+weight1*(corner1==1?wx1:wx2)+weight2*(corner2==2?wx2:wx3);
                    double wy=weight0*wy0+weight1*(corner1==1?wy1:wy2)+weight2*(corner2==2?wy2:wy3);
                    double wz=weight0*wz0+weight1*(corner1==1?wz1:wz2)+weight2*(corner2==2?wz2:wz3);
                    wx-=biasX;wy-=biasY;wz-=biasZ;
                    boolean inside=wx>=selectionMin[0]-.0001&&wx<=selectionMax[0]+.0001&&wy>=selectionMin[1]-.0001&&wy<=selectionMax[1]+.0001&&wz>=selectionMin[2]-.0001&&wz<=selectionMax[2]+.0001;
                    if(selectionPass==1&&!inside||selectionPass==2&&inside)continue;
                }
                if (vShade > 1f) vShade = 1f; else if (vShade < 0f) vShade = 0f;
                uFrac = Math.min(0.9999f, Math.max(0f, uFrac));
                vFrac = Math.min(0.9999f, Math.max(0f, vFrac));

                int argb;
                float cr, cg, cb;
                if(vertexColors!=null) {
                    int c0=color0,c1=corner1==1?color1:color2,c2=corner2==2?color2:color3;
                    cr=(float)((Image.red(c0)*weight0+Image.red(c1)*weight1+Image.red(c2)*weight2)/255);
                    cg=(float)((Image.green(c0)*weight0+Image.green(c1)*weight1+Image.green(c2)*weight2)/255);
                    cb=(float)((Image.blue(c0)*weight0+Image.blue(c1)*weight1+Image.blue(c2)*weight2)/255);
                } else {
                    cr=tintR*vShade;cg=tintG*vShade;cb=tintB*vShade;
                }
                if (atlasPixels != null) {
                    int tx, ty;
                    if (entry == null) {

                        tx = Math.min(atlasW - 1, Math.max(0, (int) ((float) uFrac * atlasW)));
                        ty = Math.min(atlasH - 1, Math.max(0, (int) ((float) vFrac * atlasH)));
                    } else {
                        // 在单张贴图的像素空间中采样，避免图集布局变化引入边缘舍入差异。

                        tx = epx + Math.min(efw-1,Math.max(0,(int)(uFrac*efw)));
                        ty = epy + Math.min(efh-1,Math.max(0,(int)(vFrac*efh)));
                    }
                    int texel = atlasPixels[ty * atlasW + tx];
                    int ta = Image.alpha(texel);
                    if (ta == 0) continue;   // 完全透明的像素不写颜色，也不写深度。
                    int tr = clamp255(Image.red(texel) * cr);
                    int tg = clamp255(Image.green(texel) * cg);
                    int tb = clamp255(Image.blue(texel) * cb);
                    argb = Image.argb(ta, tr, tg, tb);
                } else {
                    int tr = clamp255(Image.red(rgb) * vShade);
                    int tg = clamp255(Image.green(rgb) * vShade);
                    int tb = clamp255(Image.blue(rgb) * vShade);
                    argb = Image.argb(255, tr, tg, tb);
                }

                if(selectionPass==2)argb=(Math.round((argb>>>24)*.1f)<<24)|(argb&0xffffff);
                int srcA = argb >>> 24;
                if (!translucent) {
                    if (srcA < 26) continue;
                    float dVal = (float) vz;
                    if (dVal >= dep[idx]) {
                        dep[idx] = dVal;
                        if(writeColor)px[this.colorOffset+idx] = argb;
                    }
                } else {
                    // 半透明面读取不透明深度进行遮挡，但不写深度，让后方面仍能按顺序混合。


                    int colorIndex=this.colorOffset+idx;px[colorIndex] = srcOver(px[colorIndex], argb);
                }
            }
        }
    }

    private void drawOpaqueAtlasQuad(int[] px,float[] dep,int[] atlasPixels,int atlasW,int epx,int epy,int efw,int efh,
            int x0,int x1,int y0,int y1,double sx0,double sy0,double sx1,double sy1,double sx2,double sy2,double sx3,double sy3,
            double vz0,double vz1,double vz2,double vz3,float u0,float v0,float u1,float v1,float u2,float v2,float u3,float v3,
            float tintR,float tintG,float tintB,float shade,float[] ao,double d1,double d2) {
        boolean tri1=Math.abs(d1)>=1e-9,tri2=Math.abs(d2)>=1e-9;
        double inv1=tri1?1.0/d1:0,inv2=tri2?1.0/d2:0;
        double a0=(sy1-sy2)*inv1,b0=(sx2-sx1)*inv1,a1=(sy2-sy0)*inv1,b1=(sx0-sx2)*inv1;
        double c0=(sy2-sy3)*inv2,e0=(sx3-sx2)*inv2,c1=(sy3-sy0)*inv2,e1=(sx0-sx3)*inv2;
        float ao0=ao==null?0:ao[0],ao1=ao==null?0:ao[1],ao2=ao==null?0:ao[2],ao3=ao==null?0:ao[3];
        for(int y=y0;y<=y1;y++) {
            double pys=y+.5,l0row=b0*(pys-sy2),l1row=b1*(pys-sy2),m0row=e0*(pys-sy3),m1row=e1*(pys-sy3);
            int rowBase=(y-tileY0)*tileWidth-tileX0;
            int rowStart=x0,rowEnd=x1;
            if(x1-x0>6){rowStart=Integer.MAX_VALUE;rowEnd=Integer.MIN_VALUE;
                if(tri1){long span=triangleSpan(x0,x1,a0,a0*(.5-sx2)+l0row,a1,a1*(.5-sx2)+l1row);if(span>=0){rowStart=(int)(span>>32);rowEnd=(int)span;}}
                if(tri2){long span=triangleSpan(x0,x1,c0,c0*(.5-sx3)+m0row,c1,c1*(.5-sx3)+m1row);if(span>=0){rowStart=Math.min(rowStart,(int)(span>>32));rowEnd=Math.max(rowEnd,(int)span);}}
            }
            if(rowStart>rowEnd)continue;
            for(int x=rowStart;x<=rowEnd;x++) {
                double pxs=x+.5,dx=pxs-sx2,l0=a0*dx+l0row,l1=a1*dx+l1row,l2=1-l0-l1;
                double uf,vf,vz;float vShade;
                if(tri1&&l0>=-1e-7&&l1>=-1e-7&&l2>=-1e-7) {
                    uf=l0*u0+l1*u1+l2*u2;vf=l0*v0+l1*v1+l2*v2;vz=l0*vz0+l1*vz1+l2*vz2;
                    vShade=ao==null?shade:(float)(l0*ao0+l1*ao1+l2*ao2)*shade;
                } else {
                    if(!tri2)continue;
                    double dd=pxs-sx3,m0=c0*dd+m0row,m1=c1*dd+m1row,m2=1-m0-m1;
                    if(!(m0>=-1e-7&&m1>=-1e-7&&m2>=-1e-7))continue;
                    uf=m0*u0+m1*u2+m2*u3;vf=m0*v0+m1*v2+m2*v3;vz=m0*vz0+m1*vz2+m2*vz3;
                    vShade=ao==null?shade:(float)(m0*ao0+m1*ao2+m2*ao3)*shade;
                }
                int idx=rowBase+x;if((float)vz<dep[idx])continue;
                uf=Math.min(.9999f,Math.max(0f,uf));vf=Math.min(.9999f,Math.max(0f,vf));
                int tx=epx+Math.min(efw-1,Math.max(0,(int)(uf*efw)));
                int ty=epy+Math.min(efh-1,Math.max(0,(int)(vf*efh)));
                int texel=atlasPixels[ty*atlasW+tx];
                if(vShade>1f)vShade=1f;else if(vShade<0f)vShade=0f;
                float cr=tintR*vShade,cg=tintG*vShade,cb=tintB*vShade;
                int argb=Image.argb(255,clamp255(Image.red(texel)*cr),clamp255(Image.green(texel)*cg),clamp255(Image.blue(texel)*cb));
                dep[idx]=(float)vz;px[colorOffset+idx]=argb;
            }
        }
    }

    private void drawOpaqueVertexColorAtlasQuad(int[] px,float[] dep,int[] atlasPixels,int atlasW,int epx,int epy,int efw,int efh,
            int x0,int x1,int y0,int y1,double sx0,double sy0,double sx1,double sy1,double sx2,double sy2,double sx3,double sy3,
            double vz0,double vz1,double vz2,double vz3,float u0,float v0,float u1,float v1,float u2,float v2,float u3,float v3,
            int color0,int color1,int color2,int color3,double d1,double d2) {
        boolean tri1=Math.abs(d1)>=1e-9,tri2=Math.abs(d2)>=1e-9;double inv1=tri1?1.0/d1:0,inv2=tri2?1.0/d2:0;
        double a0=(sy1-sy2)*inv1,b0=(sx2-sx1)*inv1,a1=(sy2-sy0)*inv1,b1=(sx0-sx2)*inv1;
        double c0=(sy2-sy3)*inv2,e0=(sx3-sx2)*inv2,c1=(sy3-sy0)*inv2,e1=(sx0-sx3)*inv2;
        double r0=Image.red(color0),g0=Image.green(color0),bch0=Image.blue(color0),r1=Image.red(color1),g1=Image.green(color1),bch1=Image.blue(color1);
        double r2=Image.red(color2),g2=Image.green(color2),bch2=Image.blue(color2),r3=Image.red(color3),g3=Image.green(color3),bch3=Image.blue(color3);
        for(int y=y0;y<=y1;y++) {
            double py=y+.5,l0row=b0*(py-sy2),l1row=b1*(py-sy2),m0row=e0*(py-sy3),m1row=e1*(py-sy3);
            int rowBase=(y-tileY0)*tileWidth-tileX0,rowStart=x0,rowEnd=x1;
            if(x1-x0>6){rowStart=Integer.MAX_VALUE;rowEnd=Integer.MIN_VALUE;
                if(tri1){long span=triangleSpan(x0,x1,a0,a0*(.5-sx2)+l0row,a1,a1*(.5-sx2)+l1row);if(span>=0){rowStart=(int)(span>>32);rowEnd=(int)span;}}
                if(tri2){long span=triangleSpan(x0,x1,c0,c0*(.5-sx3)+m0row,c1,c1*(.5-sx3)+m1row);if(span>=0){rowStart=Math.min(rowStart,(int)(span>>32));rowEnd=Math.max(rowEnd,(int)span);}}
            }
            if(rowStart>rowEnd)continue;
            for(int x=rowStart;x<=rowEnd;x++) {
                double pixelX=x+.5,dx=pixelX-sx2,l0=a0*dx+l0row,l1=a1*dx+l1row,l2=1-l0-l1;
                double uf,vf,vz,wr,wg,wb;
                if(tri1&&l0>=-1e-7&&l1>=-1e-7&&l2>=-1e-7){uf=l0*u0+l1*u1+l2*u2;vf=l0*v0+l1*v1+l2*v2;vz=l0*vz0+l1*vz1+l2*vz2;
                    wr=(r0*l0+r1*l1+r2*l2)/255;wg=(g0*l0+g1*l1+g2*l2)/255;wb=(bch0*l0+bch1*l1+bch2*l2)/255;
                } else {if(!tri2)continue;double dd=pixelX-sx3,m0=c0*dd+m0row,m1=c1*dd+m1row,m2=1-m0-m1;
                    if(!(m0>=-1e-7&&m1>=-1e-7&&m2>=-1e-7))continue;uf=m0*u0+m1*u2+m2*u3;vf=m0*v0+m1*v2+m2*v3;vz=m0*vz0+m1*vz2+m2*vz3;
                    wr=(r0*m0+r2*m1+r3*m2)/255;wg=(g0*m0+g2*m1+g3*m2)/255;wb=(bch0*m0+bch2*m1+bch3*m2)/255;}
                int idx=rowBase+x;if((float)vz<dep[idx])continue;uf=Math.min(.9999f,Math.max(0f,uf));vf=Math.min(.9999f,Math.max(0f,vf));
                int tx=epx+Math.min(efw-1,Math.max(0,(int)(uf*efw))),ty=epy+Math.min(efh-1,Math.max(0,(int)(vf*efh)));
                int texel=atlasPixels[ty*atlasW+tx];float cr=(float)wr,cg=(float)wg,cb=(float)wb;
                int argb=Image.argb(255,clamp255(Image.red(texel)*cr),clamp255(Image.green(texel)*cg),clamp255(Image.blue(texel)*cb));
                dep[idx]=(float)vz;px[colorOffset+idx]=argb;
            }
        }
    }

    /** Conservative integer x interval for three barycentric half-planes; pixel tests remain exact in callers. */
    private static long triangleSpan(int minX,int maxX,double c0,double b0,double c1,double b1) {
        int lo=minX,hi=maxX;double eps=-1e-7,c2=-c0-c1,b2=1-b0-b1;
        long span=clipSpan(lo,hi,c0,b0,eps);if(span<0)return -1;lo=(int)(span>>32);hi=(int)span;
        span=clipSpan(lo,hi,c1,b1,eps);if(span<0)return -1;lo=(int)(span>>32);hi=(int)span;
        span=clipSpan(lo,hi,c2,b2,eps);if(span<0)return -1;lo=(int)(span>>32);hi=(int)span;
        return lo>hi?-1:((long)lo<<32)|(hi&0xffffffffL);
    }

    private static long clipSpan(int lo,int hi,double coefficient,double constant,double epsilon) {
        if(coefficient==0)return constant<epsilon?-1:((long)lo<<32)|(hi&0xffffffffL);
        double bound=(epsilon-constant)/coefficient;
        if(!Double.isFinite(bound))return ((long)lo<<32)|(hi&0xffffffffL);
        if(coefficient>0){double candidate=Math.floor(bound)-1;if(candidate>hi)return -1;if(candidate>lo)lo=(int)Math.min(hi,candidate);}
        else {double candidate=Math.ceil(bound)+1;if(candidate<lo)return -1;if(candidate<hi)hi=(int)Math.max(lo,candidate);}
        return lo>hi?-1:((long)lo<<32)|(hi&0xffffffffL);
    }

    private static int clamp255(float v) {
        int i = (int) v;
        return i < 0 ? 0 : (i > 255 ? 255 : i);
    }

    private static int scaleVertexColor(int color,float scale) {
        if(scale==1f)return color;
        int value=0;
        for(int shift=0;shift<=16;shift+=8)value|=Math.round(Math.max(0,Math.min(255,((color>>shift)&255)*scale)))<<shift;
        return value;
    }

    /** 使用非预乘透明度的源覆盖混合。 */
    private static int srcOver(int dst, int src) {
        int sa = (src >>> 24) & 0xFF;
        if (sa == 255) return src;
        if (sa == 0) return dst;
        int da = (dst >>> 24) & 0xFF;
        int outA = sa + da * (255 - sa) / 255;
        if (outA == 0) return 0;
        int sr = (src >>> 16) & 0xFF, sg = (src >>> 8) & 0xFF, sb = src & 0xFF;
        int dr = (dst >>> 16) & 0xFF, dg = (dst >>> 8) & 0xFF, db = dst & 0xFF;
        int rr = (sr * sa * 255 + dr * da * (255 - sa)) / (outA * 255);
        int rg = (sg * sa * 255 + dg * da * (255 - sa)) / (outA * 255);
        int rb = (sb * sa * 255 + db * da * (255 - sa)) / (outA * 255);
        return (outA << 24) | (clamp255(rr) << 16) | (clamp255(rg) << 8) | clamp255(rb);
    }
}
