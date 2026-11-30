import pickle, json, math, re
nodes,ways,rels=pickle.load(open('all.pkl','rb'))
LAT0,LON0=42.2770,-83.7382
KX=math.cos(math.radians(LAT0))*111320; KZ=110540
def P(i):
    la,lo,_=nodes[i]; return (round((lo-LON0)*KX,1), round(-(la-LAT0)*KZ,1))
def ring(nd):
    pts=[P(i) for i in nd if i in nodes]
    if len(pts)>1 and pts[0]==pts[-1]: pts=pts[:-1]
    return pts
def area(r):
    return sum(r[i][0]*r[(i+1)%len(r)][1]-r[(i+1)%len(r)][0]*r[i][1] for i in range(len(r)))/2
def simplify(r,eps=0.4):
    # drop near-collinear / duplicate points
    out=[]
    n=len(r)
    for i in range(n):
        a=out[-1] if out else r[i-1]; b=r[i]; c=r[(i+1)%n]
        if abs(b[0]-a[0])+abs(b[1]-a[1])<0.3: continue
        cr=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
        L=math.hypot(c[0]-a[0],c[1]-a[1])+1e-9
        if abs(cr)/L<eps*0.5 and n>4: continue
        out.append(b)
    return out
def assemble(members):
    segs=[ [x for x in ways[r][0] if x in nodes] for (ty,r,role) in members if ty=='way' and role in ('outer','') and r in ways]
    segs=[s for s in segs if len(s)>1]
    rings=[]
    while segs:
        cur=segs.pop(0)
        changed=True
        while cur[0]!=cur[-1] and changed:
            changed=False
            for k,s in enumerate(segs):
                if s[0]==cur[-1]: cur=cur+s[1:]
                elif s[-1]==cur[-1]: cur=cur+s[::-1][1:]
                elif s[-1]==cur[0]: cur=s+cur[1:]
                elif s[0]==cur[0]: cur=s[::-1]+cur[1:]
                else: continue
                segs.pop(k); changed=True; break
        if cur[0]==cur[-1]: rings.append(cur)
    return rings
GREEK=re.compile(r'\b(Alpha|Beta|Gamma|Delta|Epsilon|Zeta|Eta|Theta|Iota|Kappa|Lambda|Mu|Nu|Xi|Omicron|Pi|Rho|Sigma|Tau|Upsilon|Phi|Chi|Psi|Omega|Fraternity|Sorority|Triangle)\b')
names=[]; nidx={}
def N(s):
    if not s: return -1
    if s not in nidx: nidx[s]=len(names); names.append(s)
    return nidx[s]
B=[]; skip_ids={1637002,21070795}
def kind(t):
    b=t.get('building',''); n=t.get('name','')
    if GREEK.search(n) and b in ('residential','house','detached','yes','apartments'): return 4
    if b in ('house','detached','semidetached_house','terrace','residential','garage','garages','shed','carport') : return 1
    if b in ('university','school','college','library','dormitory','hospital','museum','stadium','sports_centre') or t.get('amenity') in ('library','university'): return 2
    if b in ('church','chapel','cathedral') or t.get('amenity')=='place_of_worship': return 3
    if b in ('apartments',): return 5
    if b in ('retail','commercial','office'): return 6
    if b=='parking' : return 7
    return 0
def height(t,r):
    def f(v):
        try: return float(re.findall(r'[\d.]+',v)[0])
        except: return None
    h=f(t.get('height','')) if 'height' in t else None
    if h is None and 'building:levels' in t:
        l=f(t['building:levels']); h=l*3.4+1 if l else None
    k=kind(t); a=abs(area(r))
    if h is None:
        b=t.get('building')
        if b in ('garage','shed','carport','garages','roof','service'): h=3.2
        elif k in (1,4): h=7.5 if a<250 else 9.5
        elif k==2: h=14+min(10,a/1500)
        elif k==5: h=13
        elif k==3: h=12
        else: h=min(6+a/150,12)
    mh=0
    if t.get('building')=='roof': mh=h-1; h=max(h,4); mh=3
    if 'min_height' in t: mh=f(t['min_height']) or 0
    return round(h,1), round(mh,1)
def addb(t,r):
    r=simplify(r)
    if len(r)<3 or abs(area(r))<6: return
    if area(r)<0: r=r[::-1]
    h,mh=height(t,r)
    flat=[c for p in r for c in p]
    B.append([h,mh,kind(t),N(t.get('name'))]+flat)
for i,(nd,t) in ways.items():
    if 'building' in t and i not in skip_ids and t.get('building')!='construction':
        if nd[0]==nd[-1]: addb(t,ring(nd))
for i,(m,t) in rels.items():
    if t.get('type') in ('multipolygon','building') and 'building' in t and i not in skip_ids:
        for rg in assemble(m): addb(t,ring(rg))
# roads
RW={'motorway':1,'trunk':1,'primary':2,'secondary':2,'tertiary':3,'residential':4,'unclassified':4,'service':5,'living_street':4,
    'footway':6,'path':6,'pedestrian':7,'cycleway':6,'steps':6,'track':6,'motorway_link':2,'secondary_link':2,'primary_link':2,'tertiary_link':3}
R=[]
for i,(nd,t) in ways.items():
    h=t.get('highway')
    if h in RW and t.get('area')!='yes' and t.get('tunnel') not in ('yes','building_passage'):
        pts=[P(x) for x in nd if x in nodes]
        if len(pts)<2: continue
        if h=='footway' and t.get('footway') in ('sidewalk',): ty=8
        else: ty=RW[h]
        R.append([ty]+[c for p in pts for c in p])
    if t.get('waterway') in ('river','stream'):
        pts=[P(x) for x in nd if x in nodes]
        if len(pts)>1: R.append([9 if t['waterway']=='river' else 10]+[c for p in pts for c in p])
# areas
def akind(t):
    if t.get('natural')=='water' or t.get('water') or t.get('landuse') in ('reservoir','basin'): return 1
    if t.get('amenity')=='parking' and 'building' not in t: return 2
    if t.get('leisure') in ('pitch','track'): return 3
    if t.get('natural') in ('wood',) or t.get('landuse')=='forest': return 4
    if t.get('leisure') in ('park','garden','playground','golf_course','nature_reserve') or t.get('landuse') in ('grass','meadow','flowerbed','recreation_ground','cemetery','village_green'): return 5
    if t.get('highway')=='pedestrian' or t.get('place')=='square' or t.get('area:highway'): return 6
    if t.get('natural')=='sand': return 7
    return 0
A=[]
def adda(k,r,name=None):
    if len(r)<3: return
    if area(r)<0: r=r[::-1]
    A.append([k,N(name)]+[c for p in r for c in p])
for i,(nd,t) in ways.items():
    k=akind(t)
    if k and nd[0]==nd[-1] and 'building' not in t: adda(k,ring(nd),t.get('name') if k in (5,4,3,1) else None)
for i,(m,t) in rels.items():
    k=akind(t)
    if k and 'building' not in t:
        for rg in assemble(m): adda(k,ring(rg),t.get('name'))
T=[]
for i,(la,lo,t) in nodes.items():
    if t.get('natural')=='tree': T+=list(P(i))
POI=[]
for i,(la,lo,t) in nodes.items():
    if t.get('name') and (t.get('tourism') in ('artwork','attraction') or t.get('amenity')=='fountain'):
        x,z=P(i); POI.append([x,z,N(t['name'])])
# bounds
xs=[B[i][k] for i in range(len(B)) for k in range(4,len(B[i]),2)]
zs=[B[i][k] for i in range(len(B)) for k in range(5,len(B[i]),2)]
print('bounds',min(xs),max(xs),min(zs),max(zs))
# stadium bbox
for rid in (1637002,):
    for rg in assemble(rels[rid][0]):
        r=ring(rg); print('stadium', min(p[0] for p in r),max(p[0] for p in r),min(p[1] for p in r),max(p[1] for p in r), len(r))
for nm in ('Burton Memorial Tower','Ann and Robert H. Lurie Tower','The Diag','Crisler Center'):
    for i,(nd,t) in ways.items():
        if t.get('name')==nm:
            r=ring(nd); print(nm, sum(p[0] for p in r)/len(r), sum(p[1] for p in r)/len(r), [round(v) for p in r for v in p][:20])
def fmt(o): return json.dumps(o,separators=(',',':'))
data={'B':B,'R':R,'A':A,'T':T,'P':POI,'N':names}
s=fmt(data); open('data.json','w').write(s)
print(len(B),len(R),len(A),len(T)//2,len(POI),len(names),len(s))
