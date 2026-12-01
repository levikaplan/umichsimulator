# Build 1 m rasters (building DSM from single returns, ground DTM) in game coordinates from USGS 3DEP LAZ tiles.
import laspy, numpy as np, glob, math, sys, os
from pyproj import Transformer, CRS
LAT0,LON0=42.2770,-83.7382
KX=math.cos(math.radians(LAT0))*111320; KZ=110540
X0,X1,Z0,Z1=-1560,3160,-3216,2331
W,H=X1-X0,Z1-Z0
dsm=np.full(H*W,-1e9,np.float32); gsum=np.zeros(H*W,np.float32); gcnt=np.zeros(H*W,np.uint16)
files=sorted(glob.glob(sys.argv[1]+'/*.laz'))
tr=None
for k,fn in enumerate(files):
    try: las=laspy.read(fn)
    except Exception as e: print('bad',fn,e); continue
    if tr is None:
        crs=las.header.parse_crs(); hz=crs.sub_crs_list[0] if crs.is_compound else crs
        tr=Transformer.from_crs(hz,'EPSG:4326',always_xy=True)
    x=np.asarray(las.x); y=np.asarray(las.y); z=np.asarray(las.z)*0.3048
    lon,lat=tr.transform(x,y)
    gx=((lon-LON0)*KX-X0).astype(np.int32); gz=((-(lat-LAT0)*KZ)-Z0).astype(np.int32)
    ok=(gx>=0)&(gx<W)&(gz>=0)&(gz<H)
    cls=np.asarray(las.classification); nr=np.asarray(las.number_of_returns)
    idx=gz*W+gx
    g=ok&(cls==2); np.add.at(gsum,idx[g],z[g]); np.add.at(gcnt,idx[g],1)
    b=ok&(cls==1)&(nr==1); np.maximum.at(dsm,idx[b],z[b])
    print(k,os.path.basename(fn),ok.sum(),flush=True)
dtm=np.where(gcnt>0,gsum/np.maximum(gcnt,1),np.nan).astype(np.float32).reshape(H,W)
dsm=dsm.reshape(H,W); dsm[dsm<-1e8]=np.nan
np.save('dtm_raw.npy',dtm); np.save('dsm.npy',dsm)
