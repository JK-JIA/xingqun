"""HTTPS adapters for staff, with DNS pinning and TLS hostname checks."""
import http.client
import ipaddress
import json
import re
import socket
import ssl
from urllib.parse import urlsplit

import vision

class Fault(Exception): pass

def require(ok, msg='没有操作权限'):
    if not ok:
        raise Fault(msg)

def protocol(fmt):
    require(fmt in ('chat','responses','anthropic','gemini'),'请选择 API 格式')
    return fmt

def normalize(value,fmt='chat'):
    protocol(fmt)
    error='请填写模型平台的公网 HTTPS 地址，例如 https://api.example.com/v1'
    require(isinstance(value,str) and 0<len(value)<=400 and value.isascii() and not re.search(r'[\s\x00-\x1f\x7f@?#%\\]',value),error)
    try:
        url=urlsplit(value)
        host=url.hostname or ''
        port=url.port
    except ValueError:
        raise Fault(error)
    require(url.scheme=='https' and port in (None,443) and '.' in host and len(host)<=253 and all(re.fullmatch('[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',part) for part in host.split('.')),error)
    require(not host.endswith(('.internal','.local','.localhost')) and host!='localhost',error)
    try:
        check_address(host)
    except ValueError:
        pass
    path=url.path.rstrip('/')
    require(all(re.fullmatch(r'[A-Za-z0-9._~-]+',p) and p not in ('.','..') for p in path.split('/')[1:]),error)
    suffix={'chat':'/chat/completions','responses':'/responses','anthropic':'/messages','gemini':'/models'}[fmt]
    path=path.removesuffix(suffix)
    if fmt=='anthropic' and path and not path.endswith('/v1'):path+='/v1'
    return 'https://'+host+(path or ('/v1beta' if fmt=='gemini' else '/v1'))

def check_address(address):
    ip=ipaddress.ip_address(address)
    require(ip.version==4 and ip.is_global and not ip.is_multicast and not ip.is_reserved and address not in ('168.63.129.16','192.0.0.9','192.0.0.10'),'请输入公网模型平台地址')

def connection(base):
    url=urlsplit(normalize(base))
    try:
        addresses=socket.getaddrinfo(url.hostname,443,socket.AF_INET,socket.SOCK_STREAM)
    except OSError:
        raise Fault('无法解析平台域名，请检查地址')
    require(addresses,'找不到平台的公网 IPv4 地址')
    for item in addresses:
        check_address(item[4][0])
    ip=addresses[0][4][0]
    conn=http.client.HTTPSConnection(url.hostname,timeout=100,context=ssl.create_default_context())
    conn._create_connection=lambda addr,timeout,source_address: socket.create_connection((ip,443),timeout,source_address)
    return conn,url.path

def credentials(base,key,config,vault):
    if not key:
        require(config and config['base']==base,'首次配置或切换平台地址时，请填写对应的 API Key')
        key=vault().decrypt(config['secret']).decode()
    require(key.isascii() and key.isprintable() and ' ' not in key and 1<=len(key)<=500,'请检查 API Key 格式')
    return key

def request(base,key,payload=None,*,fmt='chat',model=''):
    protocol(fmt)
    headers={'Content-Type':'application/json'}
    if fmt=='anthropic':headers.update({'x-api-key':key,'anthropic-version':'2023-06-01'})
    elif fmt=='gemini':headers['x-goog-api-key']=key
    else:headers['Authorization']='Bearer '+key
    route='/models'
    if payload is not None:
        if fmt=='gemini':
            model=model.removeprefix('models/')
            require(re.fullmatch('[A-Za-z0-9_][A-Za-z0-9._-]{0,99}',model),'请填写 Gemini 模型 ID')
            route='/models/'+model+':generateContent'
        else:route={'chat':'/chat/completions','anthropic':'/messages','responses':'/responses'}[fmt]
    conn,path=connection(base)
    try:
        conn.request('POST' if payload is not None else 'GET',path+route,json.dumps(payload).encode() if payload is not None else None,headers)
        res=conn.getresponse()
        if res.status!=200:
            error=res.read(8192).decode('utf8','ignore').lower()
            if payload and res.status in (400,415,422) and re.search('video_url|video input|video/mp4|视频|video modality|content.*type.*image_url',error) and re.search('unsupported|not supported|not support|invalid|unknown|expected|allowed|must be|不支持|无效|only|permitted',error):
                raise vision.UnsupportedVideo()
            if res.status in (401,403):raise Fault('平台拒绝访问，请检查 API Key 和模型权限')
            if res.status==429:raise Fault('平台额度不足或调用过于频繁，请检查用量。未自动重试。')
            if not payload:raise Fault('无法读取模型列表，可手动填写模型 ID。请核对接口地址。')
            raise Fault(f'模型平台返回 {res.status}，请检查接口路径、模型和输入格式。未自动重试。')
        return json.loads(res.read(2000000))
    except (OSError,http.client.HTTPException,ValueError):
        raise Fault('未收到有效响应，请核对平台地址、证书和调用记录。未自动重试。')
    finally:
        conn.close()

def directory(base,key,fmt):
    result=request(base,key) if fmt=='chat' else request(base,key,fmt=fmt)
    models=result.get('models' if fmt=='gemini' else 'data') if isinstance(result,dict) else None
    require(isinstance(models,list),'平台未提供兼容列表，请手动填写模型 ID')
    ids=set()
    for m in models:
        if not isinstance(m,dict):continue
        if fmt=='gemini' and 'generateContent' not in (m.get('supportedGenerationMethods') or ['generateContent']):continue
        name=m.get('name' if fmt=='gemini' else 'id')
        if not isinstance(name,str):continue
        if fmt=='gemini':name=name.removeprefix('models/')
        if re.fullmatch('[A-Za-z0-9_./:+-]{1,100}',name) and key not in name:ids.add(name)
    return sorted(ids)[:1500]

def parts(content,fmt):
    chunks=[dict(type='text',text=content)] if isinstance(content,str) else content
    out=[]
    for part in chunks:
        kind=part['type']
        if kind=='text':
            if fmt=='gemini':out.append(dict(text=part['text']))
            else:out.append(dict(type='input_text' if fmt=='responses' else 'text',text=part['text']))
            continue
        if kind=='video_url' and fmt in ('anthropic','responses'):raise vision.UnsupportedVideo()
        url=part[kind]['url']
        if fmt=='responses':out.append(dict(type='input_image',image_url=url));continue
        meta,raw=url.split(',',1);mime=meta[5:].split(';')[0]
        if fmt=='anthropic':out.append(dict(type='image',source=dict(type='base64',media_type=mime,data=raw)))
        else:out.append(dict(inlineData=dict(mimeType=mime,data=raw)))
    return out

def gateway(key,model,prompt,*,base,fmt='chat'):
    protocol(fmt)
    if fmt=='chat':data=request(base,key,dict(model=model,messages=prompt,stream=False))
    else:
        system=prompt[0]['content'];content=parts(prompt[-1]['content'],fmt)
        if fmt=='anthropic':payload=dict(system=system,model=model,max_tokens=4096,messages=[dict(role='user',content=content)])
        elif fmt=='responses':payload=dict(model=model,store=False,instructions=system,input=[dict(role='user',content=content)])
        else:payload=dict(systemInstruction=dict(parts=[dict(text=system)]),contents=[dict(role='user',parts=content)])
        data=request(base,key,payload,fmt=fmt,model=model)
    try:
        if fmt=='chat':reply=data['choices'][0]['message']['content']
        elif fmt=='anthropic':reply='\n'.join(b['text'] for b in data['content'] if b.get('type')=='text')
        elif fmt=='responses':reply=data.get('output_text') or '\n'.join(b['text'] for m in data['output'] if m.get('type')=='message' for b in m['content'] if b.get('type')=='output_text')
        else:reply='\n'.join(p['text'] for p in data['candidates'][0]['content']['parts'] if 'text' in p and not p.get('thought'))
    except (TypeError,KeyError,IndexError,AttributeError):raise Fault('平台回复与所选 API 格式不匹配，请核对地址和格式')
    require(isinstance(reply,str) and reply.strip(),'模型未返回有效内容')
    return reply[:16000]
