import xml.etree.ElementTree as ET, glob, json, math, collections
nodes={}; ways={}; rels={}
for f in sorted(glob.glob('tiles/*.xml')):
    r=ET.parse(f).getroot()
    for n in r.iter('node'):
        i=int(n.get('id')); nodes[i]=(float(n.get('lat')),float(n.get('lon')),{t.get('k'):t.get('v') for t in n.findall('tag')})
    for w in r.iter('way'):
        ways[int(w.get('id'))]=([int(x.get('ref')) for x in w.findall('nd')],{t.get('k'):t.get('v') for t in w.findall('tag')})
    for rl in r.iter('relation'):
        rels[int(rl.get('id'))]=([(m.get('type'),int(m.get('ref')),m.get('role')) for m in rl.findall('member')],{t.get('k'):t.get('v') for t in rl.findall('tag')})
import pickle; pickle.dump((nodes,ways,rels),open('all.pkl','wb'))
print(len(nodes),len(ways),len(rels))
c=collections.Counter()
for w,(nd,t) in ways.items():
    for k in ('building','highway','landuse','leisure','natural','amenity'):
        if k in t: c[k+'='+t[k]]+=1
for k,v in c.most_common(70): print(k,v)
print(sum(1 for n in nodes.values() if n[2].get('natural')=='tree'))
