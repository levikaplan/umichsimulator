import rasterio, numpy as np, math, glob
from pyproj import Transformer
LAT0,LON0=42.2770,-83.7382
KX=math.cos(math.radians(LAT0))*111320; KZ=110540
X0,X1,Z0,Z1=-1560,3160,-3216,2331
W,H=X1-X0,Z1-Z0
out=np.zeros((H,W,3),np.uint8); have=np.zeros((H,W),bool)
gx=np.arange(W)+X0+0.5
for fn in sorted(glob.glob('../naip/*.tif')):
    with rasterio.open(fn) as ds:
        tr=Transformer.from_crs('EPSG:4326',ds.crs,always_xy=True)
        img=ds.read([1,2,3]); inv=~ds.transform
        print(fn,ds.crs,img.shape,flush=True)
        for r0 in range(0,H,500):
            zz=np.arange(r0,min(H,r0+500))+Z0+0.5
            X,Z=np.meshgrid(gx,zz)
            lon=X/KX+LON0; lat=LAT0-Z/KZ
            ux,uy=tr.transform(lon,lat)
            c,r=inv*(ux,uy); c=c.astype(np.int64); r=r.astype(np.int64)
            ok=(c>=0)&(c<img.shape[2])&(r>=0)&(r<img.shape[1])
            blk=out[r0:r0+len(zz)]; hv=have[r0:r0+len(zz)]
            for b in range(3):
                v=blk[...,b]; v[ok]=img[b][r[ok],c[ok]]
            hv|=ok
        del img
print('coverage',have.mean())
np.save('naip.npy',out)
from PIL import Image; Image.fromarray(out[::4,::4]).save('naip_small.jpg',quality=80)
