import numpy as np, json, sys
from scipy import ndimage
X0,Z0=-1560,-3216
veg=np.load('veg.npy'); dtm=np.load('dtm.npy'); dsm=np.load('dsm.npy'); rgb=np.load('naip.npy').astype(np.float32)/255
chm=np.nan_to_num(veg-dtm,nan=0); chm[chm>45]=0
bld=np.nan_to_num(dsm-dtm,nan=0)
# remove building edges: vegetation within 1 m of a building roof at similar height
chm[(bld>2.5)&(np.abs(chm-bld)<1.5)]=0
s=ndimage.gaussian_filter(chm,1.2)
mx=ndimage.maximum_filter(s,size=7)
peaks=(s==mx)&(s>4.5)
zz,xx=np.nonzero(peaks)
h=chm[zz,xx]; hs=s[zz,xx]
r,g,b=rgb[zz,xx,0],rgb[zz,xx,1],rgb[zz,xx,2]; lum=0.3*r+0.59*g+0.11*b
con=(lum<0.17)&(g>r+0.01)&(g>b)
D=json.load(open(sys.argv[1]))
out=[]
for x,z,hh,c in zip(xx,zz,np.maximum(h,hs),con): out+= [int(x+X0), int(z+Z0), round(float(min(hh,32)),1), int(c)]
D['TT']=out
json.dump(D,open(sys.argv[2],'w'),separators=(',',':'))
print(len(xx),'trees',con.mean(),'conifer frac', np.percentile(h,[10,50,90]))
