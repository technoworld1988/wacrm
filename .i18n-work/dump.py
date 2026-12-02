import json,sys
d=json.load(open('/home/claude/wacrm/messages/en.json'))
def walk(n,p):
  if isinstance(n,dict):
    for k,v in n.items(): yield from walk(v,f'{p}.{k}' if p else k)
  else: yield p,n
for sec in sys.argv[1:]:
  for k,v in walk(d[sec],sec): print(k+'\t'+json.dumps(v,ensure_ascii=False))
