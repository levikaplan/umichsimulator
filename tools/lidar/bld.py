import json, numpy as np, math, sys
import shapely
from shapely.geometry import Polygon, MultiPoint
from scipy import ndimage
X0,Z0=-1560,-3216
src=sys.argv[1]; dst=sys.argv[2]
D=json.load(open(src))
dsm=np.load('dsm.npy'); dtm=np.load('dtm_raw.npy'); rgb=np.load('naip.npy')
H,W=dsm.shape
# fill ground under buildings with the nearest ground cell, then smooth a little
miss=np.isnan(dtm)
idx=ndimage.distance_transform_edt(miss,return_distances=False,return_indices=True)
dtm=dtm[tuple(idx)]; dtm=ndimage.uniform_filter(dtm,5)
nd=dsm-dtm
np.save('dtm.npy',dtm.astype(np.float32))
L=[]; X=[]; stats={'lidar':0,'gable':0,'hip':0,'flat':0,'blocks':0,'none':0,'new':0}
def cells(poly):
    x0,z0,x1,z1=poly.bounds
    xs=np.arange(math.floor(x0),math.ceil(x1))+0.5; zs=np.arange(math.floor(z0),math.ceil(z1))+0.5
    if len(xs)==0 or len(zs)==0: return None
    XX,ZZ=np.meshgrid(xs,zs); m=shapely.contains_xy(poly,XX,ZZ)
    gx=(XX[m]-X0).astype(int); gz=(ZZ[m]-Z0).astype(int)
    ok=(gx>=0)&(gx<W)&(gz>=0)&(gz<H)
    return XX[m][ok],ZZ[m][ok],gx[ok],gz[ok]
for bi,b in enumerate(D['B']):
    h,mh,kind=b[0],b[1],b[2]; f=b[6:]
    pts=list(zip(f[0::2],f[1::2]))
    ent=[0,-1,0,0,0,0]  # [lidar?, roofType(-1 keep,0 flat,1 gable,2 hip), eave, top, axis(0 long,1 short), colour int]
    try: poly=Polygon(pts)
    except Exception: L.append(0); continue
    if not poly.is_valid: poly=poly.buffer(0)
    if poly.is_empty or poly.area<6: L.append(0); continue
    inner=poly.buffer(-0.8) if poly.area>40 else poly
    if inner.is_empty: inner=poly
    c=cells(inner)
    if c is None or len(c[0])<4: L.append(0); stats['none']+=1; continue
    xs,zs,gx,gz=c
    col=np.median(rgb[gz,gx].reshape(-1,3),axis=0).astype(int)
    ent[5]=int(col[0])<<16|int(col[1])<<8|int(col[2])
    v=nd[gz,gx]; good=~np.isnan(v)
    if mh>0.5 or good.mean()<0.35 or good.sum()<6: L.append(ent); stats['none']+=1; continue
    vv=v[good]; top=float(np.percentile(vv,95))
    if top<2.4 or np.median(vv)<1.6:
        L.append(ent); stats['new']+=1; continue   # built after the 2016 survey (or not seen): keep OSM
    ent[0]=1; stats['lidar']+=1
    base=float(np.median(vv))
    rr=poly.minimum_rotated_rectangle; rc=list(rr.exterior.coords)[:4]
    e1=np.subtract(rc[1],rc[0]); e2=np.subtract(rc[2],rc[1]); l1=np.hypot(*e1); l2=np.hypot(*e2)
    if l1>=l2: ua=e1/l1; hl,hw=l1/2,l2/2
    else: ua=e2/l2; hl,hw=l2/2,l1/2
    va=np.array([-ua[1],ua[0]]); ctr=np.mean(rc,axis=0)
    rect=poly.area/max(rr.area,1)
    fitted=False
    if poly.area<2200 and rect>0.74 and hw<20:
        u=(xs[good]-ctr[0])*ua[0]+(zs[good]-ctr[1])*ua[1]; w=(xs[good]-ctr[0])*va[0]+(zs[good]-ctr[1])*va[1]
        models={0:np.zeros_like(u),1:-np.abs(w),2:-np.abs(u),3:-np.maximum(np.abs(w),np.abs(u)-(hl-hw))}
        res={}
        for k,g in models.items():
            if k==0: a=vv.mean(); r=np.sqrt(np.mean((vv-a)**2)); res[k]=(r,a,0); continue
            A=np.vstack([np.ones_like(g),g]).T; sol,*_=np.linalg.lstsq(A,vv,rcond=None); a,s=sol
            r=np.sqrt(np.mean((A@sol-vv)**2)); res[k]=(r,a,s)
        best=min((1,2,3),key=lambda k:res[k][0])
        r,a,s=res[best]
        half=hw if best in (1,3) else hl
        if s>0.18 and s<2.2 and r<0.85*res[0][0] and s*half>0.8:
            ridge=a; eave=a-s*half
            if eave>2.2 and ridge<60:
                ent[1]=2 if best==3 else 1; ent[2]=round(float(eave),1); ent[3]=round(float(ridge),1); ent[4]=1 if best==2 else 0
                stats['hip' if best==3 else 'gable']+=1; fitted=True
    if not fitted and kind in (1,4) and poly.area<900:
        lo=float(np.percentile(vv,15)); hi=float(np.percentile(vv,95))
        if hi-lo>1.4 and lo>2.2:
            ent[1]=2; ent[2]=round(lo+0.3,1); ent[3]=round(hi,1); ent[4]=0; stats['hip']+=1; fitted=True
    if not fitted:
        ent[1]=0; ent[2]=round(base,1); ent[3]=round(base,1); stats['flat']+=1
        # taller parts of the building (towers, wings, penthouses)
        c2=cells(poly)
        if c2 is not None and len(c2[0])>30:
            xs2,zs2,gx2,gz2=c2; v2=nd[gz2,gx2]
            x0,z0,x1,z1=poly.bounds; ox,oz=math.floor(x0),math.floor(z0)
            grid=np.zeros((int(math.ceil(z1))-oz+1,int(math.ceil(x1))-ox+1),bool); val=np.full(grid.shape,np.nan)
            ii=(zs2-0.5-oz).astype(int); jj=(xs2-0.5-ox).astype(int)
            hi=np.nan_to_num(v2,nan=-9)>base+3.0; grid[ii[hi],jj[hi]]=True; val[ii,jj]=v2
            grid=ndimage.binary_opening(grid,iterations=1)
            lab,n=ndimage.label(grid)
            comps=[]
            for k in range(1,n+1):
                m=lab==k; cnt=m.sum()
                if cnt<24: continue
                zz,xx=np.nonzero(m); hv=val[m]; hv=hv[~np.isnan(hv)]
                if len(hv)<10: continue
                ptsc=[(ox+x+dx,oz+z+dz) for x,z in zip(xx,zz) for dx,dz in ((0,0),(1,0),(0,1),(1,1))]
                hull=MultiPoint(ptsc).convex_hull.intersection(poly)
                if hull.is_empty or hull.area<18: continue
                if hull.geom_type!='Polygon': hull=max(hull.geoms,key=lambda g:g.area) if hasattr(hull,'geoms') else None
                if hull is None or hull.geom_type!='Polygon': continue
                hull=hull.simplify(0.6)
                comps.append((hull.area,float(np.percentile(hv,85)),hull))
            comps.sort(key=lambda c:-c[0])
            for a,tp,hull in comps[:8]:
                if tp<base+2.5: continue
                cc=list(hull.exterior.coords)[:-1]
                if Polygon(cc).exterior.is_ccw==Polygon(pts).exterior.is_ccw: pass
                X.append([bi,round(base,1),round(tp,1)]+[round(v,1) for p in cc for v in p]); stats['blocks']+=1
    L.append(ent)
D['L']=L; D['X']=X
json.dump(D,open(dst,'w'),separators=(',',':'))
print(stats, len(X))
