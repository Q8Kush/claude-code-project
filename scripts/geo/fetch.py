# Download OpenStreetMap-derived data (Overture Maps, ODbL) for every city in geo/cities.json.
# Usage: python scripts/geo/fetch.py <out-dir> [release]    (pip install pyarrow shapely)
import sys,os,time,json
import pyarrow.fs as fs, pyarrow.parquet as pq, pyarrow.compute as pc, pyarrow as pa
from concurrent.futures import ThreadPoolExecutor
px=os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy')
s3=fs.S3FileSystem(anonymous=True,region='us-west-2',proxy_options=px,tls_ca_file_path=os.environ.get('SSL_CERT_FILE','/etc/ssl/certs/ca-certificates.crt')) if px else fs.S3FileSystem(anonymous=True,region='us-west-2')
ROOT=os.path.join(os.path.dirname(__file__),'..','..'); OUT=sys.argv[1]
R='overturemaps-us-west-2/release/%s/'%(sys.argv[2] if len(sys.argv)>2 else '2026-12-16.0')
B={k:tuple(v['bbox']) for k,v in json.load(open(os.path.join(ROOT,'geo','cities.json'))).items()}
def footer(f):
    for i in range(4):
        try: return f,pq.ParquetFile(s3.open_input_file(f.path))
        except Exception as e: err=e; time.sleep(1)
    raise err
def run(theme,typ,cols):
    files=[f for f in s3.get_file_info(fs.FileSelector(f'{R}theme={theme}/type={typ}/')) if f.path.endswith('.parquet')]
    print(theme,typ,len(files),flush=True)
    jobs=[]
    with ThreadPoolExecutor(24) as ex:
        for f,p in ex.map(footer,files):
            md=p.metadata; names=[md.schema.column(i).path for i in range(md.num_columns)]
            ix=[names.index('bbox.'+k) for k in('xmin','xmax','ymin','ymax')]
            for g in range(md.num_row_groups):
                rg=md.row_group(g); s=[rg.column(i).statistics for i in ix]
                if any(x is None for x in s): continue
                for c,(a,b,cc,d) in B.items():
                    if s[0].min<=cc and s[1].max>=a and s[2].min<=d and s[3].max>=b: jobs.append((c,f.path,g))
    print(' rowgroups',len(jobs),flush=True)
    def rd(j):
        c,path,g=j; a,b,cc,d=B[c]
        pf=pq.ParquetFile(s3.open_input_file(path),pre_buffer=True); have=set(pf.schema_arrow.names)
        t=pf.read_row_group(g,columns=[x for x in cols+['bbox'] if x in have])
        bb=t['bbox'].combine_chunks()
        m=pc.and_(pc.and_(pc.less_equal(bb.field('xmin'),cc),pc.greater_equal(bb.field('xmax'),a)),pc.and_(pc.less_equal(bb.field('ymin'),d),pc.greater_equal(bb.field('ymax'),b)))
        return c,t.filter(m)
    out={}
    with ThreadPoolExecutor(6) as ex:
        for c,t in ex.map(rd,jobs): out.setdefault(c,[]).append(t)
    for c,ts in out.items():
        t=pa.concat_tables(ts,promote_options='default'); pq.write_table(t,os.path.join(OUT,f'{c}_{typ}.parquet')); print(' ',c,typ,t.num_rows,flush=True)
G=['id','geometry']
T={'segment':('transportation',G+['subtype','class','names','connectors','access_restrictions','road_surface']),
'place':('places',G+['names','basic_category','taxonomy','confidence','addresses']),
'water':('base',G+['subtype','class','names']),'land_use':('base',G+['subtype','class','names']),
'division':('divisions',G+['subtype','names']),'division_area':('divisions',G+['subtype','names']),
'infrastructure':('base',G+['subtype','class','names'])}
for t in T:
    try: run(T[t][0],t,T[t][1])
    except Exception as e: print('ERR',t,repr(e)[:400])
