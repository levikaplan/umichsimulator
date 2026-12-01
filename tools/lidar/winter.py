import numpy as np, os
from PIL import Image
from scipy import ndimage
X0,Z0=-1560,-3216
rgb=np.load('naip.npy').astype(np.float32)/255
dsm=np.load('dsm.npy'); dtm=np.load('dtm.npy')
r,g,b=rgb[...,0],rgb[...,1],rgb[...,2]
exg=2*g-r-b
lum=0.3*r+0.59*g+0.11*b
mx=np.maximum(np.maximum(r,g),b); mn=np.minimum(np.minimum(r,g),b); sat=mx-mn
pv=(exg<0.02)&(lum>0.30)&(sat<0.12)
pv=ndimage.binary_opening(pv,iterations=1); pv=ndimage.binary_closing(pv,iterations=1)
veg=1-ndimage.gaussian_filter(pv.astype(np.float32),0.7)
paved=np.stack([lum*0.85+0.10,lum*0.85+0.11,lum*0.85+0.135],-1)
paved=np.clip((paved-0.5)*0.8+0.52,0,1)
snow=np.array([0.94,0.955,0.98],np.float32)
noise=ndimage.gaussian_filter(np.random.RandomState(1).rand(*lum.shape).astype(np.float32),1.2)
snowc=snow[None,None,:]*(0.975+0.03*(noise[...,None]-0.5)*4)
# light dusting on paved areas too
dust=np.clip(0.18+0.25*(lum[...,None]>0.45),0,0.45)
out=paved*(1-dust)+snowc*dust
v=veg[...,None]
out=out*(1-v)+snowc*v
img=(np.clip(out,0,1)*255).astype(np.uint8)
os.makedirs('../game/ground',exist_ok=True)
H,W=img.shape[:2]; T=1024
for tj in range(0,H,T):
    for ti in range(0,W,T):
        tile=np.full((T,T,3),240,np.uint8); part=img[tj:tj+T,ti:ti+T]; tile[:part.shape[0],:part.shape[1]]=part
        Image.fromarray(tile).save(f'../game/ground/g_{ti//T}_{tj//T}.jpg',quality=78)
Image.fromarray(img[2800:3600,1300:2300]).save('winter_crop.png')
print(W,H,(W+T-1)//T,(H+T-1)//T)
