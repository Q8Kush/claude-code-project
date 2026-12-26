# Turn the raw parquet files into: road graph (binary), search places (json) and map layers (geojson for tiles.js).
# Usage: python scripts/geo/build.py <raw-dir> <work-dir>
import sys,os,json,gzip,math,struct,re
import numpy as np, pyarrow.parquet as pq
from shapely import wkb
from shapely.geometry import mapping,box
RAW,WORK=sys.argv[1],sys.argv[2]; ROOT=os.path.join(os.path.dirname(__file__),'..','..')
CITIES=json.load(open(os.path.join(ROOT,'geo','cities.json')))
# rickshaw speeds (km/h) by road class: used to choose the route and to estimate arrival
SPEED={'motorway':30,'trunk':32,'primary':30,'secondary':28,'tertiary':26,'unclassified':22,'residential':20,'living_street':14,'service':14,'track':10,'unknown':14}
CLS=list(SPEED)
AR=re.compile('[\u0600-\u06ff]')
def rd(c,t):
    p=os.path.join(RAW,f'{c}_{t}.parquet'); return pq.read_table(p).to_pylist() if os.path.exists(p) else []
def names(n):
    if not n: return '',''
    com=dict(n.get('common') or []); pr=n.get('primary') or ''
    ar=com.get('ar') or (pr if AR.search(pr) else ''); en=com.get('en') or ('' if AR.search(pr) else pr)
    return ar.strip(),en.strip()
def hav(a,b):
    la1,la2=math.radians(a[1]),math.radians(b[1]); d=math.sin((la2-la1)/2)**2+math.cos(la1)*math.cos(la2)*math.sin(math.radians(b[0]-a[0])/2)**2
    return 12742000*math.asin(math.sqrt(d))
def feat(g,**p): return {'type':'Feature','geometry':mapping(g),'properties':{k:v for k,v in p.items() if v not in ('',None)}}
for c,meta in CITIES.items():
    bb=box(*meta['bbox']); layers={k:[] for k in('roads','rail','water','land','buildings','labels')}; places=[]; seen=set()
    def place(ar,en,kind,x,y,w):
        k=(ar or en,round(x,3),round(y,3))
        if (ar or en) and k not in seen: seen.add(k); places.append([ar,en,kind,round(x,6),round(y,6),w])
    nid={}; nodes=[]; E=[]; geo=bytearray(); offs=[]; rn={}; names_=['']; roadpts={}
    def node(key,p):
        i=nid.get(key)
        if i is None: i=nid[key]=len(nodes); nodes.append(p)
        return i
    for r in rd(c,'segment'):
        g=wkb.loads(r['geometry']); ar,en=names(r['names'])
        if r['subtype']=='rail': layers['rail'].append(feat(g.simplify(1e-5))); continue
        if r['subtype']!='road': continue
        cl=r['class'] or 'unknown'
        layers['roads'].append(feat(g.simplify(8e-6),c=cl,n=ar or en,e=en or ar))
        if cl not in SPEED: continue
        ow_f=ow_b=False; deny=False
        for a in r['access_restrictions'] or []:
            if a['access_type']!='denied' or a.get('between'): continue
            w=a.get('when')
            if not w: deny=True; continue
            if w.get('mode') or w.get('vehicle') or w.get('during') or w.get('using'): continue
            if w.get('heading')=='backward': ow_b=True
            elif w.get('heading')=='forward': ow_f=True
        if deny: continue
        nm=ar or en; ni=rn.setdefault(nm,len(rn)+1) if nm else 0
        if nm and ni==len(names_): names_.append(nm)
        P=list(g.coords); cum=[0.]
        for a,b in zip(P,P[1:]): cum.append(cum[-1]+hav(a,b))
        tot=cum[-1]
        if tot<=0: continue
        cons=sorted(((k['at'],k['connector_id']) for k in r['connectors'] or []))
        if not cons or cons[0][0]>1e-9: cons.insert(0,(0.,r['id']+'a'))
        if cons[-1][0]<1-1e-9: cons.append((1.,r['id']+'b'))
        def at(d):
            j=min(np.searchsorted(cum,d,side='right'),len(cum)-1); s0,s1=cum[j-1],cum[j]; t=0 if s1==s0 else (d-s0)/(s1-s0)
            return (P[j-1][0]+(P[j][0]-P[j-1][0])*t,P[j-1][1]+(P[j][1]-P[j-1][1])*t)
        for (t0,k0),(t1,k1) in zip(cons,cons[1:]):
            d0,d1=t0*tot,t1*tot
            if d1-d0<.05 and k0==k1: continue
            pts=[at(d0)]+[p for p,q in zip(P,cum) if d0+.01<q<d1-.01]+[at(d1)]
            a,b=node(k0,pts[0]),node(k1,pts[-1])
            offs.append(len(geo)//8)
            for x,y in pts: geo+=struct.pack('<ii',round(x*1e6),round(y*1e6))
            E.append((a,b,max(1,round((d1-d0)*10)),CLS.index(cl)|(16 if ow_f else 0)|(32 if ow_b else 0),ni))
        if nm and tot>60: roadpts.setdefault(nm,[0,None,en]); q=roadpts[nm]; (q.__setitem__(1,at(tot/2)),q.__setitem__(0,tot)) if tot>q[0] else None
    offs.append(len(geo)//8)
    # keep only the largest connected component flag so we never snap to an isolated stub
    par=list(range(len(nodes)))
    def fnd(x):
        while par[x]!=x: par[x]=par[par[x]]; x=par[x]
        return x
    for a,b,*_ in E: par[fnd(a)]=fnd(b)
    from collections import Counter
    roots=[fnd(i) for i in range(len(nodes))]; big=Counter(roots).most_common(1)[0]
    keep=[i for i,e in enumerate(E) if roots[e[0]]==big[0]]
    g2=bytearray(); of2=[]
    for i in keep: of2.append(len(g2)//8); g2+=geo[offs[i]*8:offs[i+1]*8]
    of2.append(len(g2)//8); A=np.array([E[i] for i in keep],dtype=np.int64); remap=-np.ones(len(nodes),np.int64); used=np.unique(A[:,:2]); remap[used]=np.arange(len(used))
    head=json.dumps({'nodes':len(used),'edges':len(A),'pts':len(g2)//8,'names':names_,'classes':CLS,'speeds':[SPEED[k] for k in CLS]},ensure_ascii=False).encode()
    head+=b' '*((-len(head)-8)%8)
    body=b''.join([np.array([[nodes[i][0]*1e6,nodes[i][1]*1e6] for i in used]).round().astype('<i4').tobytes(),remap[A[:,0]].astype('<i4').tobytes(),remap[A[:,1]].astype('<i4').tobytes(),A[:,2].astype('<i4').tobytes(),A[:,3].astype('<i4').tobytes(),A[:,4].astype('<i4').tobytes(),np.array(of2,dtype='<i4').tobytes(),bytes(g2)])
    with gzip.open(os.path.join(ROOT,'geo',c+'.graph.gz'),'wb',9) as f: f.write(struct.pack('<4sI',b'JKG1',len(head))+head+body)
    for r in rd(c,'water'):
        g=wkb.loads(r['geometry']).intersection(bb)
        if g.is_empty or g.geom_type in('Point','MultiPoint'): continue
        ar,en=names(r['names']); layers['water'].append(feat(g.simplify(2e-5),n=ar or en,line=1 if 'Line' in g.geom_type else None))
    for r in rd(c,'land_use'):
        g=wkb.loads(r['geometry']).intersection(bb); ar,en=names(r['names'])
        if g.is_empty: continue
        p=g.representative_point()
        if 'Polygon' in g.geom_type and r['subtype'] in('park','agriculture','recreation','education','medical','military','residential','cemetery','pedestrian','golf','managed'): layers['land'].append(feat(g.simplify(2e-5),c=r['subtype'],n=ar or en))
        if (ar or en) and r['subtype'] in('education','medical','park','recreation','religious','transportation'): place(ar,en,r['subtype'],p.x,p.y,3)
    for r in rd(c,'division'):
        g=wkb.loads(r['geometry']); ar,en=names(r['names'])
        if g.intersects(bb) and r['subtype'] in('locality','neighborhood','macrohood','microhood','borough'):
            place(ar,en,'area',g.x,g.y,6); layers['labels'].append(feat(g,k='city' if r['subtype']=='locality' else 'hood',n=ar or en,e=en or ar))
    for r in rd(c,'place'):
        g=wkb.loads(r['geometry']); ar,en=names(r['names'])
        if g.intersects(bb) and (r['confidence'] or 0)>=.55 and len(ar or en)<70:
            place(ar,en,(r.get('basic_category') or 'place'),g.x,g.y,2+r['confidence'])
            if r['confidence']>=.75: layers['labels'].append(feat(g,k='poi',n=ar or en,e=en or ar))
    for r in rd(c,'infrastructure'):
        g=wkb.loads(r['geometry']); ar,en=names(r['names'])
        if g.intersects(bb) and (ar or en) and r['subtype'] in('transit','bridge','airport','pier'): p=g.representative_point(); place(ar,en,r['class'] or r['subtype'],p.x,p.y,4)
    for nm,(ln,p,en) in roadpts.items(): place(nm if AR.search(nm) else '',en,'road',p[0],p[1],1)
    json.dump(places,open(os.path.join(ROOT,'geo',c+'.places.json'),'w'),ensure_ascii=False,separators=(',',':'))
    for k,v in layers.items(): json.dump({'type':'FeatureCollection','features':v},open(os.path.join(WORK,f'{c}_{k}.geojson'),'w'),ensure_ascii=False,separators=(',',':'))
    print(c,'nodes',len(used),'edges',len(A),'of',len(E),'places',len(places),{k:len(v) for k,v in layers.items()},flush=True)
