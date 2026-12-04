import json,glob,copy,sys
en=json.load(open('/home/claude/wacrm/messages/en.json'))
def leaves(n,p=''):
  if isinstance(n,dict):
    for k,v in n.items(): yield from leaves(v,f'{p}.{k}' if p else k)
  else: yield p,n
enkeys=dict(leaves(en))
for lang in ['hi','bn']:
  out=copy.deepcopy(en); done=set(); bad=[]
  for f in sorted(glob.glob(f'/home/claude/tr/{lang}/*.tsv')):
    for i,line in enumerate(open(f,encoding='utf8')):
      line=line.rstrip('\n')
      if not line: continue
      k,v=line.split('\t',1); v=json.loads(v)
      if k not in enkeys: bad.append(k); continue
      node=out; parts=k.split('.')
      for p in parts[:-1]: node=node[p]
      node[parts[-1]]=v; done.add(k)
  json.dump(out,open(f'/home/claude/wacrm/messages/{lang}.json','w'),ensure_ascii=False,indent=2)
  open(f'/home/claude/wacrm/messages/{lang}.json','a').write('\n')
  skip=('Api.','Validation.','LibErrors.')
  todo=[k for k in enkeys if k not in done and not k.startswith(skip)]
  print(lang,'translated',len(done),'remaining UI',len(todo),'unknown keys',bad[:5])
