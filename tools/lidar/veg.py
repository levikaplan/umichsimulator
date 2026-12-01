# canopy height model from multi-return vegetation points, then individual tree tops
import laspy, numpy as np, glob, math, sys
from pyproj import Transformer
LAT0,LON0=42.2770,-83.7382
KX=math.cos(math.radians(LAT0))*111320; KZ=110540
X0,X1,Z0,Z1=-1560,3160,-3216,2331
W,H=X1-X0,Z1-Z0
veg=np.full(H*W,-1e9,np.float32)
tr=None
for fn in sorted(glob.glob('../lidar/*.laz')):
    try: las=laspy.read(fn)
    except Exception as e: print('bad',fn); continue
    if tr is None:
        crs=las.header.parse_crs(); hz=crs.sub_crs_list[0] if crs.is_compound else crs
        tr=Transformer.from_crs(hz,'EPSG:4326',always_xy=True)
    cls=np.asarray(las.classification); nr=np.asarray(las.number_of_returns)
    m=(cls==1)&(nr>1)
    x=np.asarray(las.x)[m]; y=np.asarray(las.y)[m]; z=np.asarray(las.z)[m]*0.3048
    lon,lat=tr.transform(x,y)
    gx=((lon-LON0)*KX-X0).astype(np.int32); gz=((-(lat-LAT0)*KZ)-Z0).astype(np.int32)
    ok=(gx>=0)&(gx<W)&(gz>=0)&(gz<H)
    np.maximum.at(veg,(gz*W+gx)[ok],z[ok])
veg=veg.reshape(H,W); veg[veg<-1e8]=np.nan
np.save('veg.npy',veg)
