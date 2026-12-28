package io.github.litematicrender.render.scene;

import io.github.litematicrender.world.*;
import java.util.*;

/** 只在占用区段附近分配光照，远处空白不分配体素数组。 */
public final class SparseLightVolume implements LightSampler {
    // 对 X/Z 坐标进行混合哈希，避免宽建筑中产生长碰撞链。
    private static int coordinateHash(int x,int y,int z) {
        int hash=x*0x8da6b343^y*0xd8163841^z*0xcb1ab31f;
        hash^=hash>>>16;hash*=0x7feb352d;hash^=hash>>>15;return hash;
    }
    private static final int[][] DIRECTIONS={{1,0,0},{-1,0,0},{0,1,0},{0,-1,0},{0,0,1},{0,0,-1}};
    private static final int[] DELTA={1,-1,256,-256,16,-16};
    private static final java.util.concurrent.ForkJoinPool LIGHT_POOL=new java.util.concurrent.ForkJoinPool(Math.max(1,Math.min(12,Runtime.getRuntime().availableProcessors())));
    private static final class Chunk {
        final int sx,sy,sz,id;
        BlockState[] cells;
        boolean occupied;
        final Chunk[] neighbors=new Chunk[6];
        final LightPage sky=new LightPage(),block=new LightPage();
        Chunk(int sx,int sy,int sz,int id){this.sx=sx;this.sy=sy;this.sz=sz;this.id=id;}
    }
    private final int sx,sy,sz;
    private final BlockShape shapes;
    private final boolean realLighting;
    private final LightVolume.Cells source;
    private static final class ColumnData {
        final int x,z;
        int blocker=-1;
        TreeMap<Integer,Integer> absorption;
        int top=-1;
        byte[] levels;
        ColumnData(int x,int z){this.x=x;this.z=z;}
        int calculate(int y) {
            if(y<=blocker)return 0;
            int level=15,previous=-1;
            if(absorption==null)return 15;
            for(var entry:absorption.tailMap(y,true).descendingMap().entrySet()) {
                if(level<15)level-=previous-entry.getKey()-1;
                level-=entry.getValue();previous=entry.getKey();
                if(level<=0)return 0;
            }
            return Math.max(0,level-(level<15?previous-y:0));
        }
        void freeze() {
            top=absorption==null||absorption.isEmpty()?-1:absorption.lastKey();
            // 首个吸收格至少降低一级亮度，再经过 14 格后光照归零。
            if(top>blocker){levels=new byte[15];for(int i=0;i<levels.length;i++)levels[i]=(byte)calculate(top-i);}
            absorption=null;
        }
        int direct(int y) {
            if(y<=blocker)return 0;
            if(y>top)return 15;
            int depth=top-y;return depth<15?levels[depth]:0;
        }
    }
    private ColumnData[] columnTable=new ColumnData[256];
    private final List<ColumnData> columnList=new ArrayList<>();
    private Chunk[] chunkTable=new Chunk[256];
    private final List<Chunk> ids=new ArrayList<>();
    private boolean computed,hasBlockLight;
    private final ThreadLocal<java.util.IdentityHashMap<BlockState,Integer>> traits=ThreadLocal.withInitial(java.util.IdentityHashMap::new);
    public SparseLightVolume(int sx,int sy,int sz,BlockShape shapes){this(sx,sy,sz,shapes,false);}
    public SparseLightVolume(int sx,int sy,int sz,BlockShape shapes,boolean realLighting){this(sx,sy,sz,shapes,realLighting,null);}
    public SparseLightVolume(int sx,int sy,int sz,BlockShape shapes,boolean realLighting,LightVolume.Cells source){this.sx=sx;this.sy=sy;this.sz=sz;this.shapes=shapes;this.realLighting=realLighting;this.source=source;}
    private Chunk findChunk(int x,int y,int z) {
        Chunk[] table=this.chunkTable;int mask=table.length-1,slot=coordinateHash(x,y,z)&mask;
        while(true) {
            Chunk c=table[slot];if(c==null)return null;
            if(c.sx==x&&c.sy==y&&c.sz==z)return c;
            slot=(slot+1)&mask;
        }
    }
    private void insertChunk(Chunk chunk) {
        if((ids.size()+1)*2>chunkTable.length) {
            Chunk[] grown=new Chunk[chunkTable.length*2];int mask=grown.length-1;
            for(Chunk existing:chunkTable) {
                if(existing==null)continue;
                int slot=coordinateHash(existing.sx,existing.sy,existing.sz)&mask;
                while(grown[slot]!=null)slot=(slot+1)&mask;
                grown[slot]=existing;
            }
            chunkTable=grown;
        }
        int mask=chunkTable.length-1,slot=coordinateHash(chunk.sx,chunk.sy,chunk.sz)&mask;
        while(chunkTable[slot]!=null)slot=(slot+1)&mask;
        chunkTable[slot]=chunk;ids.add(chunk);
    }
    private ColumnData findColumn(int x,int z) {
        ColumnData[] table=this.columnTable;int mask=table.length-1,slot=coordinateHash(x,0,z)&mask;
        while(true) {
            ColumnData c=table[slot];if(c==null)return null;
            if(c.x==x&&c.z==z)return c;
            slot=(slot+1)&mask;
        }
    }
    private ColumnData getOrCreateColumn(int x,int z) {
        ColumnData existing=findColumn(x,z);if(existing!=null)return existing;
        if((columnList.size()+1)*2>columnTable.length) {
            ColumnData[] grown=new ColumnData[columnTable.length*2];int mask=grown.length-1;
            for(ColumnData c:columnTable) {
                if(c==null)continue;
                int slot=coordinateHash(c.x,0,c.z)&mask;
                while(grown[slot]!=null)slot=(slot+1)&mask;
                grown[slot]=c;
            }
            columnTable=grown;
        }
        ColumnData created=new ColumnData(x,z);
        int mask=columnTable.length-1,slot=coordinateHash(x,0,z)&mask;
        while(columnTable[slot]!=null)slot=(slot+1)&mask;
        columnTable[slot]=created;columnList.add(created);
        return created;
    }
    private Chunk create(int x,int y,int z) {
        Chunk existing=findChunk(x,y,z);if(existing!=null)return existing;
        long available=Runtime.getRuntime().maxMemory()-(Runtime.getRuntime().totalMemory()-Runtime.getRuntime().freeMemory());
        if(available<16L*1024*1024) {
            // 仅在真正触及硬门槛准备报错前尝试回收一次可释放对象，避免正常分配期频繁全停 GC。
            System.gc();
            available=Runtime.getRuntime().maxMemory()-(Runtime.getRuntime().totalMemory()-Runtime.getRuntime().freeMemory());
            if(available<16L*1024*1024)throw new IllegalArgumentException("投影过大，分块光照所需内存不足；请拆分投影。");
        }
        Chunk created=new Chunk(x,y,z,ids.size());insertChunk(created);return created;
    }
    private static int index(int x,int y,int z){return ((y&15)<<8)|((z&15)<<4)|(x&15);}
    private int lightTraits(BlockState state) {
        if(state==null)return 1;
        var cache=traits.get();Integer packed=cache.get(state);if(packed!=null)return packed;
        int opacity=LightVolume.skyOpacity(state,shapes),emission=realLighting?LightVolume.realEmission(state):LightVolume.emission(state);
        int flags=(shapes.lightPermeable(state)?1:0)|((opacity&15)<<1)|((emission&15)<<5);cache.put(state,flags);return flags;
    }
    private static int opacity(int packed){return (packed>>>1)&15;}
    private static int emission(int packed){return (packed>>>5)&15;}
    private static boolean permeable(int packed){return (packed&1)!=0;}
    private boolean inside(int x,int y,int z){return x>=0&&y>=0&&z>=0&&x<sx&&y<sy&&z<sz;}
    public void put(int x,int y,int z,BlockState state) {
        if(computed)throw new IllegalStateException("lighting already computed");
        if(!inside(x,y,z))throw new IllegalArgumentException("light cell outside bounds");
        Chunk chunk=create(x>>4,y>>4,z>>4);chunk.occupied=true;
        if(source==null){if(chunk.cells==null)chunk.cells=new BlockState[4096];chunk.cells[index(x,y,z)]=state;}
    }
    private BlockState state(Chunk chunk,int local) {
        if(!chunk.occupied)return null;
        if(source==null)return chunk.cells[local];
        return source.at(chunk.sx*16+(local&15),chunk.sy*16+(local>>8),chunk.sz*16+((local>>4)&15));
    }
    public int sectionCount(){return ids.size();}
    @Override public void compute() {
        if(computed)return;computed=true;
        List<Chunk> occupied=new ArrayList<>(ids);
        for(Chunk chunk:occupied) {
            if(Thread.currentThread().isInterrupted())throw new java.util.concurrent.CancellationException();
            int cx=chunk.sx,cy=chunk.sy,cz=chunk.sz;
            for(int dx=-1;dx<=1;dx++)for(int dy=-1;dy<=1;dy++)for(int dz=-1;dz<=1;dz++) {
                int x=cx+dx,y=cy+dy,z=cz+dz;
                if(x>=0&&y>=0&&z>=0&&x<=(sx-1)/16&&y<=(sy-1)/16&&z<=(sz-1)/16)create(x,y,z);
            }
            if(realLighting)for(int z=0;z<16;z++)for(int x=0;x<16;x++) {
                int gx=cx*16+x,gz=cz*16+z;ColumnData data=null;
                for(int y=0;y<16;y++) {
                    int local=(y<<8)|(z<<4)|x,opacity=opacity(lightTraits(state(chunk,local)));
                    if(opacity==0)continue;
                    int gy=cy*16+y;if(data==null)data=getOrCreateColumn(gx,gz);
                    if(opacity>=15)data.blocker=Math.max(data.blocker,gy);
                    else {if(data.absorption==null)data.absorption=new TreeMap<>();data.absorption.put(gy,opacity);}
                }
            }
        }
        int columnCount=0;
        for(ColumnData column:columnList){
            if((columnCount++&1023)==0&&Thread.currentThread().isInterrupted())throw new java.util.concurrent.CancellationException();
            column.freeze();
        }
        for(Chunk chunk:ids)for(int d=0;d<6;d++)chunk.neighbors[d]=findChunk(chunk.sx+DIRECTIONS[d][0],chunk.sy+DIRECTIONS[d][1],chunk.sz+DIRECTIONS[d][2]);
        for(Chunk chunk:ids)chunk.sky.fill(15);
        java.util.concurrent.atomic.AtomicBoolean anyBlockLight=new java.util.concurrent.atomic.AtomicBoolean();
        LIGHT_POOL.submit(()->ids.parallelStream().forEach(chunk->{
            if(Thread.currentThread().isInterrupted())throw new java.util.concurrent.CancellationException();
            for(int z=0;z<16;z++)for(int x=0;x<16;x++) {
                int wx=chunk.sx*16+x,wz=chunk.sz*16+z;ColumnData column=realLighting?findColumn(wx,wz):null;
                for(int y=0;y<16;y++) {
                    int local=(y<<8)|(z<<4)|x,wy=chunk.sy*16+y;
                    if(!inside(wx,wy,wz)){chunk.sky.set(local,0);continue;}
                    int flags=lightTraits(state(chunk,local)),emission=emission(flags);
                    int direct=column==null?15:column.direct(wy);
                    chunk.sky.set(local,permeable(flags)?(realLighting?direct:15):0);chunk.block.set(local,emission);
                    if(emission>0)anyBlockLight.set(true);
                }
            }
        })).join();
        hasBlockLight=anyBlockLight.get();
        if(realLighting){seedEmptyBorders();parallelPropagation();compact();return;}

        propagateBlock();compact();
    }
    private void compact(){for(Chunk chunk:ids){chunk.sky.compact();chunk.block.compact();}}
    private void parallelPropagation() {
        if(!hasBlockLight){propagateReal(true);return;}
        if(!Boolean.parseBoolean(System.getProperty("litematicrender.light.parallel","true"))||(long)sx*sy*sz<262_144||Runtime.getRuntime().availableProcessors()<2){propagateReal(true);propagateReal(false);return;}
        var failure=new java.util.concurrent.atomic.AtomicReference<Throwable>();
        Thread skyThread=Thread.ofPlatform().name("sparse-sky-light").daemon(true).unstarted(()->{try{propagateReal(true);}catch(Throwable error){failure.compareAndSet(null,error);}});
        Thread blockThread=Thread.ofPlatform().name("sparse-block-light").daemon(true).unstarted(()->{try{propagateReal(false);}catch(Throwable error){failure.compareAndSet(null,error);}});
        skyThread.start();blockThread.start();
        try{skyThread.join();blockThread.join();}catch(InterruptedException stopped){skyThread.interrupt();blockThread.interrupt();Thread.currentThread().interrupt();throw new java.util.concurrent.CancellationException("光照计算已取消");}
        Throwable error=failure.get();if(error instanceof RuntimeException runtime)throw runtime;if(error instanceof Error fatal)throw fatal;if(error!=null)throw new IllegalStateException(error);
    }
    private int direct(int x,int y,int z){ColumnData data=findColumn(x,z);return data==null?15:data.direct(y);}
    /** 未分配空气中的天空光按曼哈顿半径由近及远解析计算，命中可提前终止。 */
    private int emptySky(int x,int y,int z) {
        int value=direct(x,y,z);
        for(int d=1;d<=14&&15-d>value;d++) {
            for(int step=0;step<d&&15-d>value;step++) {
                value=Math.max(value,skyAtOffset(x+d-step,y,z+step,d));
                value=Math.max(value,skyAtOffset(x-step,y,z+d-step,d));
                value=Math.max(value,skyAtOffset(x-d+step,y,z-step,d));
                value=Math.max(value,skyAtOffset(x+step,y,z-d+step,d));
            }
        }
        return value;
    }
    private int skyAtOffset(int nx,int ny,int nz,int distance) {
        return nx>=0&&nz>=0&&nx<sx&&nz<sz?direct(nx,ny,nz)-distance:0;
    }
    private void seedEmptyBorders() {
        LIGHT_POOL.submit(()->ids.parallelStream().forEach(chunk->{
            for(int local=0;local<4096;local++) {
                if(local==0&&Thread.currentThread().isInterrupted())throw new java.util.concurrent.CancellationException();
                int lx=local&15,ly=local>>8,lz=(local>>4)&15;if(lx!=0&&lx!=15&&ly!=0&&ly!=15&&lz!=0&&lz!=15)continue;
                int x=chunk.sx*16+lx,y=chunk.sy*16+ly,z=chunk.sz*16+lz;if(!inside(x,y,z))continue;
                int flags=lightTraits(state(chunk,local));if(!permeable(flags))continue;int opacity=opacity(flags);
                for(int[] d:DIRECTIONS) {
                    int nx=x+d[0],ny=y+d[1],nz=z+d[2];
                    if(!inside(nx,ny,nz)||findChunk(nx>>4,ny>>4,nz>>4)!=null)continue;
                    int source=emptySky(nx,ny,nz),cost=d[1]==1&&source==15&&opacity==0?0:Math.max(1,opacity);
                    chunk.sky.set(local,Math.max(chunk.sky.get(local),Math.max(0,source-cost)));
                }
            }
        })).join();
    }
    private void propagateReal(boolean skylight) {
        var queue=new LongQueue();var pending=new BitSet[ids.size()];
        for(Chunk chunk:ids) {
            pending[chunk.id]=new BitSet(4096);LightPage values=skylight?chunk.sky:chunk.block;
            for(int local=0;local<4096;local++)if(values.get(local)>1&&canSpread(chunk,local,skylight)){queue.add(((long)chunk.id<<12)|local);pending[chunk.id].set(local);}
        }
        while(queue.size>0) {
            if(Thread.currentThread().isInterrupted())throw new java.util.concurrent.CancellationException();
            long packed=queue.remove();Chunk chunk=ids.get((int)(packed>>>12));int local=(int)(packed&4095);
            pending[chunk.id].clear(local);int level=(skylight?chunk.sky:chunk.block).get(local);if(level<=1)continue;
            int x=chunk.sx*16+(local&15),y=chunk.sy*16+(local>>8),z=chunk.sz*16+((local>>4)&15);
            for(int d=0;d<6;d++) {
                int[] direction=DIRECTIONS[d];
                int nx=x+direction[0],ny=y+direction[1],nz=z+direction[2];if(!inside(nx,ny,nz))continue;
                Chunk target=neighbor(chunk,local,d);if(target==null)continue;
                int destination=index(nx,ny,nz);
                LightPage channel=skylight?target.sky:target.block;
                if(channel.get(destination)>=(skylight&&d==3&&level==15?15:level-1))continue;
                int flags=lightTraits(state(target,destination));
                if(!permeable(flags))continue;
                int opacity=opacity(flags);
                int cost=skylight&&d==3&&level==15&&opacity==0?0:Math.max(1,opacity),value=level-cost;
                LightPage values=skylight?target.sky:target.block;
                if(value>values.get(destination)) {
                    values.set(destination,value);
                    if(value>1&&!pending[target.id].get(destination)){queue.add(((long)target.id<<12)|destination);pending[target.id].set(destination);}
                }
            }
        }
    }
    private static Chunk neighbor(Chunk chunk,int local,int direction) {
        int axis=direction<2?local&15:direction<4?local>>8:(local>>4)&15;
        return axis==((direction&1)==0?15:0)?chunk.neighbors[direction]:chunk;
    }
    private boolean canSpread(Chunk chunk,int local,boolean skylight) {
        int level=(skylight?chunk.sky:chunk.block).get(local);
        for(int d=0;d<6;d++) {
            Chunk target=neighbor(chunk,local,d);if(target==null)continue;
            int destination=(local+DELTA[d])&4095;
            // 跨 X/Z 边界时只回绕对应坐标，保持其他轴不变。
            if(target!=chunk)destination=d<2?(local&~15)|((local+DELTA[d])&15):d<4?(local&255)|((local+DELTA[d])&3840):(local&~240)|((local+DELTA[d])&240);
            int cost=skylight&&d==3&&level==15?0:1;
            if((skylight?target.sky:target.block).get(destination)<level-cost)return true;
        }
        return false;
    }
    private void propagateBlock() {
        var queue=new LongQueue(); long enqueued=0,capacity=(long)sx*sy*sz;
        // 保持旧密集路径的光源播种顺序，包括队列饱和时的行为。
        var seeds=new ArrayList<Long>();
        for(Chunk chunk:ids)for(int local=0;local<4096;local++)if(chunk.block.get(local)>1)seeds.add(((long)chunk.id<<12)|local);
        seeds.sort(Comparator.comparingLong(this::voxelIndex));
        for(long seed:seeds){queue.add(seed);enqueued++;}
        while(queue.size>0) {
            if(Thread.currentThread().isInterrupted())throw new java.util.concurrent.CancellationException();
            long packed=queue.remove();Chunk chunk=ids.get((int)(packed>>>12));int local=(int)(packed&4095);
            int level=chunk.block.get(local);if(level<=1)continue;
            int x=chunk.sx*16+(local&15),y=chunk.sy*16+(local>>8),z=chunk.sz*16+((local>>4)&15);
            for(int[] direction:DIRECTIONS) {
                int nx=x+direction[0],ny=y+direction[1],nz=z+direction[2];if(!inside(nx,ny,nz))continue;
                Chunk target=findChunk(nx>>4,ny>>4,nz>>4);if(target==null)continue;
                int destination=index(nx,ny,nz);BlockState state=state(target,destination);if(!shapes.lightPermeable(state))continue;
                int value=level-1;LightPage values=target.block;
                if(value>values.get(destination)){values.set(destination,value);if(value>1&&enqueued<capacity){queue.add(((long)target.id<<12)|destination);enqueued++;}}
            }
        }
    }
    private long voxelIndex(long packed) {
        Chunk chunk=ids.get((int)(packed>>>12));int local=(int)(packed&4095);
        int x=chunk.sx*16+(local&15),y=chunk.sy*16+(local>>8),z=chunk.sz*16+((local>>4)&15);
        return ((long)y*sz+z)*sx+x;
    }
    private static final class SampleCache { int x=Integer.MIN_VALUE,y,z;Chunk chunk; }
    private final ThreadLocal<SampleCache> sampleCache=ThreadLocal.withInitial(SampleCache::new);
    private Chunk sampleChunk(int x,int y,int z) {
        SampleCache cache=sampleCache.get();
        if(cache.x==x&&cache.y==y&&cache.z==z)return cache.chunk;
        int dx=x-cache.x,dy=y-cache.y,dz=z-cache.z;Chunk result=null;
        boolean adjacent=cache.chunk!=null&&Math.abs((long)dx)+Math.abs((long)dy)+Math.abs((long)dz)==1;
        if(adjacent)result=cache.chunk.neighbors[dx==1?0:dx==-1?1:dy==1?2:dy==-1?3:dz==1?4:5];
        else result=findChunk(x,y,z);
        cache.x=x;cache.y=y;cache.z=z;cache.chunk=result;return result;
    }
    @Override public int cellLight(int x,int y,int z) {
        if(!inside(x,y,z))return 15<<8;
        Chunk chunk=sampleChunk(x>>4,y>>4,z>>4);
        if(chunk==null)return (realLighting?emptySky(x,y,z):15)<<8;
        int local=index(x,y,z);return (chunk.sky.get(local)<<8)|(chunk.block.get(local)&255);
    }
    @Override public LightSampler forSection(int x,int y,int z) {
        if(!computed)throw new IllegalStateException("Light snapshot is not ready");
        // 投影原点可能不对齐区段，每轴需覆盖 -1～17 的采样范围。
        final int bx=(x-1)>>4,by=(y-1)>>4,bz=(z-1)>>4;
        final Chunk[] neighborhood=new Chunk[27];
        for(int dy=0;dy<3;dy++)for(int dz=0;dz<3;dz++)for(int dx=0;dx<3;dx++)
            neighborhood[(dy*3+dz)*3+dx]=findChunk(bx+dx,by+dy,bz+dz);
        return new LightSampler() {
            public void compute(){throw new IllegalStateException("Read-only light snapshot");}
            public int cellLight(int sx,int sy,int sz) {
                if(!inside(sx,sy,sz))return 15<<8;
                int dx=(sx>>4)-bx,dy=(sy>>4)-by,dz=(sz>>4)-bz;
                if(dx<0||dy<0||dz<0||dx>=3||dy>=3||dz>=3)return SparseLightVolume.this.cellLight(sx,sy,sz);
                Chunk chunk=neighborhood[(dy*3+dz)*3+dx];if(chunk==null)return (realLighting?emptySky(sx,sy,sz):15)<<8;
                int local=index(sx,sy,sz);return chunk.sky.get(local)<<8|chunk.block.get(local);
            }
        };
    }
    private static final class LongQueue {
        long[] values=new long[4096];int head,size;
        void add(long value){if(size==values.length){long[] grown=new long[Math.multiplyExact(values.length,2)];for(int i=0;i<size;i++)grown[i]=values[(head+i)%values.length];values=grown;head=0;}values[(head+size)%values.length]=value;size++;}
        long remove(){long result=values[head];head=(head+1)%values.length;size--;return result;}
    }
}
