"""Offline Skill acceptance. No upstream generation or real account data."""
import base64,io,json,subprocess,tempfile,threading,unittest,zipfile,hashlib
from email.parser import BytesParser
from email.policy import default
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch,Mock
import imageio_ffmpeg
from PIL import Image
import server as s, skillbook as sk

WIRE_REQUEST=sk.request
IMAGE='nano-banana-2'
VIDEO='seedance-2-0-mini-720p-i2v'
DRAFT='建议竖向构图。\n<xq>{"skill":"nano-banana","prompt":"蓝色海岸上的一座白色灯塔"}</xq>'

class Skills(unittest.TestCase):
    def setUp(self):
        tmp=self.enterContext(tempfile.TemporaryDirectory());self.root=Path(tmp)
        self.enterContext(patch.object(s,'DB',self.root/'sandbox.db'))
        self.remote=self.enterContext(patch.object(sk,'request',side_effect=self.gateway))
        self.chat=self.enterContext(patch.object(s,'gateway',return_value=DRAFT))
        self.enterContext(patch.object(sk.provider,'connection',side_effect=AssertionError('offline')))
        s.init();s.init()
        self.a,self.b=[s.act(dict(op='register',name=n,handle=n,password='test-only'))['_cookie'] for n in ('aaa','bbb')]
        self.api('save_model',base=sk.HOST,key='test-offline',model='planner')
        self.api('save_agent',profile=1,name='制片人',bio='制作',skills=list(sk.NAMES))
        self.api('create',name='演示',agents=[1]);self.api('request',handle='bbb');self.api('answer',self.b,target=1,accept=True)
        self.api('invite',target=2);self.api('respond',self.b,accept=True)
        buf=io.BytesIO();Image.new('RGB',(90,160),'blue').save(buf,format='PNG');self.img=buf.getvalue()
        self.price=.2;self.posts=[];self.pending=False;self.fail=False
    def gateway(self,path,key='',payload=None):
        if payload is not None:
            self.posts.append((path,payload))
            if self.fail:raise TimeoutError()
            if path=='/v1/images/generations':return dict(data=[dict(b64_json=base64.b64encode(self.img).decode())])
            return dict(id='task_demo')
        if path=='/v1/videos/task_demo':return dict(id='task_demo',status='queued' if self.pending else 'completed',video_url='https://example.org/result.mp4')
        if path=='/v1/models':return dict(data=[dict(id=x) for x in (IMAGE,VIDEO)])
        if path=='/api/status':return dict(data=dict(quota_display_type='CNY',usd_exchange_rate=1,quota_per_unit=500000))
        if path=='/api/pricing':return dict(data=[dict(model_name=m,model_price=p,quota_type=1,enable_groups=['base','high'],supported_endpoint_types=[e],model_price_type=t) for m,p,e,t in [(IMAGE,self.price,'image-generation',''),(VIDEO,.25,'OpenAI视频','second')]],group_ratio=dict(base=1,high=1.5),supported_endpoint={'image-generation':dict(path='/v1/images/generations',method='POST'),'OpenAI视频':dict(path='/v1/videos',method='POST')})
        self.failTest(path)
    def api(self,op,who=None,**kw):return s.act(dict({'op':op,'room':1},**kw),who or self.a)
    def edit(self,skills):
        a=self.api('state')['library'][0];self.api('save_agent',profile=1,target=1,revision=a['revision'],name='制片人',bio='制作',skills=skills)
    def send(self,nonce='single',room=1):
        b=self.api('state',room=room)['bots'][0]
        self.api('send',room=room,nonce=nonce,body='@制片人 请画一张灯塔',models=[[b['id'],b['model'],b['revision']]])
        return self.api('state',room=room)['messages'][-1]['id']
    def quote(self,code='nano-banana',source=None,room=1):
        fields=dict(room=room,agent=1,source=source or self.send(room=room),code=code)
        q=self.api('skill_quote',**fields,prompt='竖屏拍摄一座白色灯塔',frame='https://example.org/a.jpg' if code=='seedance' else '')
        return dict(fields,token=q['token'],approved=True,amount=q['amount'])
    def test_library(self):
        item=dict(title='色彩设计',body='采用海蓝色和银灰色',enabled=True)
        code=self.api('skill_save',**item)['code'];self.edit([code,'nano-banana']);self.send()
        self.assertIn(item['body'],str(self.chat.call_args.args[2]));self.assertNotIn('test-offline',str(self.chat.call_args.args[2]))
        self.assertNotIn('body',self.api('state')['skillbook'][-1]);self.assertEqual(self.api('state')['skillProfile'],1)
        with self.assertRaises(s.Fault):self.api('skill_content',self.b,code=code)
        with self.assertRaises(s.Fault):self.api('skill_save',**item)
        rev=self.api('skill_content',code=code)['revision'];self.api('skill_save',code=code,revision=rev,**dict(item,enabled=False))
        self.send('next');self.assertNotIn(item['body'],str(self.chat.call_args.args[2]))
        with self.assertRaises(s.Fault):self.api('skill_remove',code=code,revision=rev)
        self.api('skill_remove',code=code,revision=self.api('skill_content',code=code)['revision']);self.assertEqual(self.api('state')['library'][0]['skills'],['nano-banana'])
        self.edit([]);self.send('last');self.assertNotIn('仅可为以下技能',str(self.chat.call_args.args[2]))
    def test_import(self):
        md=b'---\nname: contrast\n---\n# Guide';buf=io.BytesIO()
        with zipfile.ZipFile(buf,'w') as z:z.writestr('color/SKILL.md',md);z.writestr('ignored.py','raise RuntimeError()')
        for raw in [md,buf.getvalue()]:self.assertEqual(self.api('skill_import',data=base64.b64encode(raw).decode())['title'],'contrast')
        with zipfile.ZipFile(buf,'a') as z:z.writestr('second/SKILL.md',md)
        for raw in [buf.getvalue(),b'<html>',b'PKbad',b'a'*65537,b'\x00']:
            with self.assertRaises(s.Fault):sk.read_md(raw)
        http=Mock();http.getresponse.return_value.status=200;http.getresponse.return_value.read.return_value=md
        with patch.object(sk.provider,'connection',return_value=(http,'')):
            self.assertEqual(self.api('skill_import',url='https://github.com/example/demo/tree/main/color')['title'],'contrast')
            self.assertEqual(http.request.call_args.args,('GET','/example/demo/main/color/SKILL.md'))
        self.assertEqual(len(self.api('state')['skillbook']),4)
    def test_roles_and_channel(self):
        for name,skills in [('审核员',['seedance']),('独立复核',['独立审片','nano-banana'])]:
            with self.assertRaises(s.Fault):self.api('save_agent',name=name,bio='复核',profile=1,skills=skills)
        src=self.send();st=self.api('state');self.assertEqual(st['skillDrafts'][0]['message'],src);self.assertNotIn('<xq>',st['messages'][-1]['body'])
        self.assertEqual(self.api('state',self.b)['skillDrafts'],[])
        with self.assertRaises(s.Fault):self.api('skill_quote',self.b,source=src,code='nano-banana',agent=1,prompt='试画')
        with self.assertRaisesRegex(s.Fault,'没有下单'):self.quote('kling',src)
        self.assertEqual(self.posts,[])
    def test_confirm_once(self):
        q=self.quote();self.assertEqual(q['amount'],30);self.assertEqual(self.posts,[])
        for bad in [dict(amount=1),dict(approved=False),dict(token='expired')]:
            with self.assertRaises(s.Fault):self.api('skill_confirm',**dict(q,**bad))
        original=sk.directory;barrier=threading.Barrier(2)
        def sync(key):barrier.wait(6);return original(key)
        def run(_):
            try:return self.api('skill_confirm',**q)['status']
            except s.Fault:return 'blocked'
        with patch.object(sk,'directory',side_effect=sync),ThreadPoolExecutor(2) as pool:self.assertCountEqual(list(pool.map(run,range(2))),['blocked','已交付'])
        self.assertEqual(len(self.posts),1);self.assertEqual(self.posts[0][0],'/v1/images/generations');self.assertEqual(self.posts[0][1]['n'],1)
        order=self.api('state')['orders'][0];self.assertEqual(self.api('state',self.b)['orders'],[])
        self.assertEqual(base64.b64decode(self.api('download',target=order['asset'])['data']),self.img)
        self.assertEqual(self.api('skill_prompt',target=order['id'])['prompt'],'竖屏拍摄一座白色灯塔')
        with self.assertRaises(s.Fault):self.api('skill_prompt',self.b,target=order['id'])
        with self.assertRaises(s.Fault):self.quote(source=q['source'])
    def test_price_expiry_and_revoke(self):
        q=self.quote();self.price=.3
        with self.assertRaises(s.Fault):self.api('skill_confirm',**q)
        self.price=.2;q2=self.quote(source=q['source'])
        with self.assertRaises(s.Fault):self.api('skill_confirm',**q)
        with closing(s.db()) as c,c:c.execute('update skill_orders set created=created-601')
        with self.assertRaises(s.Fault):self.api('skill_confirm',**q2)
        q=self.quote(source=q['source']);self.api('skill_bind',profile=0)
        with self.assertRaises(s.Fault):self.api('skill_confirm',**q)
        self.api('skill_bind',profile=1);self.edit(['seedance'])
        with self.assertRaises(s.Fault):self.api('skill_confirm',**q)
        self.assertEqual(self.posts,[])
    def test_timeout(self):
        self.fail=True;q=self.quote();self.assertEqual(self.api('skill_confirm',**q)['status'],'结果待核对')
        with self.assertRaises(s.Fault):self.api('skill_confirm',**q)
        self.assertEqual(len(self.posts),1)
    def test_reconciliation(self):
        self.fail=True;q=self.quote();order=self.api('skill_confirm',**q);other=self.send('another')
        blocked=self.quote(source=other)
        with self.assertRaisesRegex(s.Fault,'另开新单'):self.api('skill_confirm',**blocked)
        self.assertEqual(len(self.posts),1)
        self.assertEqual(self.api('skill_receipts',self.b)['items'],[])
        fields=dict(target=order['id'],verified=True,paid=25)
        with self.assertRaises(s.Fault):self.api('skill_reconcile',self.b,**fields)
        with self.assertRaises(s.Fault):self.api('skill_reconcile',**dict(fields,verified=False))
        self.api('skill_reconcile',**fields)
        self.assertEqual(self.api('skill_receipts')['items'][0]['paid'],25)
        with self.assertRaises(s.Fault):self.api('skill_reconcile',**fields)
        with self.assertRaises(s.Fault):self.quote(source=q['source'])
        self.quote(source=other);self.assertEqual(len(self.posts),1)
    def test_pending_does_not_lock_other_rooms(self):
        self.fail=True;first=self.quote();old=self.api('skill_confirm',**first);self.fail=False
        room=self.api('create',name='b',agents=[1])['room']
        args=dict(room=room,source=0,agent=1,code='nano-banana',model=IMAGE,ratio='16:9')
        same='竖屏拍摄一座白色灯塔'
        quote=self.api('skill_quote',**args,prompt=same)
        prior=quote['prior'];self.assertEqual(prior['id'],old['id']);self.assertFalse(prior['active'])
        req=dict(args,approved=True,token=quote['token'],amount=quote['amount'])
        for extra in [{},{'separateOrder':True,'priorStamp':'wrong'}]:
            with self.assertRaisesRegex(s.Fault,'另开新单'):self.api('skill_confirm',**req,**extra)
        self.assertEqual(len(self.posts),1)
        req.update(separateOrder=True,priorStamp=prior['stamp'])
        self.assertEqual(self.api('skill_confirm',**req)['status'],'已交付')
        with self.assertRaises(s.Fault):self.api('skill_confirm',**req)
        with self.assertRaises(s.Fault):self.api('skill_confirm',**first)
        for rid in [room,1]:
            new=dict(args,room=rid);quote=self.api('skill_quote',**new,prompt='另一张风景图')
            self.assertIsNone(quote['prior']);self.assertEqual(self.api('skill_confirm',**new,approved=True,token=quote['token'],amount=quote['amount'])['status'],'已交付')
        self.assertEqual(len(self.posts),4)
        with closing(s.db()) as c:
            self.assertEqual(c.execute('select status from skill_orders where id=?',(old['id'],)).fetchone()[0],'结果待核对')
            self.assertFalse(c.execute('select 1 from skill_checks').fetchone())
    def test_parallel_tabs_same_quote(self):
        room=self.api('create',name='b',agents=[1])['room']
        def pending(rid):
            args=dict(room=rid,source=0,agent=1,code='nano-banana')
            x=self.api('skill_quote',**args,prompt='新的画面')
            return dict(args,approved=True,token=x['token'],amount=x['amount'])
        one,two=pending(1),pending(room)
        self.assertEqual(self.api('skill_confirm',**one)['status'],'已交付')
        with self.assertRaises(s.Fault):self.api('skill_confirm',**two)
        self.assertEqual(len(self.posts),1)
    def test_duplicate_active_and_stale_warning(self):
        self.fail=True;old=self.api('skill_confirm',**self.quote());self.fail=False
        req=dict(source=0,agent=1,code='nano-banana');same='竖屏拍摄一座白色灯塔'
        def status(value):
            with closing(s.db()) as c,c:c.execute('update skill_orders set status=? where id=?',(value,old['id']))
        status('取回中');q=self.api('skill_quote',**req,prompt=same);self.assertTrue(q['prior']['active'])
        with self.assertRaisesRegex(s.Fault,'正在处理'):self.api('skill_confirm',**req,approved=True,token=q['token'],amount=q['amount'],separateOrder=True,priorStamp=q['prior']['stamp'])
        status('结果待核对');q=self.api('skill_quote',**req,prompt=same);status('已交付')
        with self.assertRaisesRegex(s.Fault,'状态已改变'):self.api('skill_confirm',**req,approved=True,token=q['token'],amount=q['amount'],separateOrder=True,priorStamp=q['prior']['stamp'])
        self.assertEqual(len(self.posts),1)
    def test_private_and_frame(self):
        rid=self.api('private',target=1)['room'];mid=self.send(room=rid)
        with self.assertRaisesRegex(s.Fault,'首帧'):self.api('skill_quote',room=rid,source=mid,agent=1,code='seedance',prompt='海浪')
        q=self.quote(source=mid,room=rid);self.assertEqual(self.api('skill_confirm',**q)['status'],'已交付')
        self.assertEqual(self.api('state')['orders'],[]);self.assertEqual(self.api('skill_receipts')['items'][0]['room'],rid)
    def test_direct_native_and_mj(self):
        def mock(path,key='',payload=None):
            if path=='/v1/models':return {'data':[{'id':x} for x in ['nano-banana-3-4k','mj_imagine']]}
            if path=='/api/pricing':
                rates=self.gateway(path);rates['data']=[]
                for name,endpoint,url in [('nano-banana-3-4k','Gemini','/v1beta/models/{model}:generateContent'),('mj_imagine','Midjourney绘图','/mj/submit/imagine')]:
                    rates['data'].append(dict(model_name=name,model_price=.3,enable_groups=['high'],quota_type=1,supported_endpoint_types=[endpoint]))
                    rates['supported_endpoint'][endpoint]=dict(path=url,method='POST')
                rates['supported_endpoint']['Midjourney任务详情']=dict(path='/mj/task/{id}/fetch',method='GET');return rates
            if path=='/api/status':return self.gateway(path)
            if path=='/mj/task/987/fetch':return dict(id='987',action='IMAGINE',status='SUCCESS',imageUrl='https://example.org/mj.png')
            self.posts.append((path,payload))
            if path=='/mj/submit/imagine':return dict(code=1,result=987)
            return dict(candidates=[dict(content=dict(parts=[{'text':'ok'},{'inlineData':{'data':base64.b64encode(self.img).decode()}}]))])
        self.remote.side_effect=mock
        rid=self.api('private',target=1)['room']
        for code in ('nano-banana','mj'):
            fields=dict(agent=1,source=0,room=rid,code=code)
            if code=='mj':
                with self.assertRaises(s.Fault):self.api('skill_quote',**fields,prompt='beach --repeat 8',ratio='16:9')
            token=self.api('skill_quote',**fields,prompt='海边的灯塔'*1700 if code!='mj' else 'a lighthouse',ratio='16:9')
            self.assertEqual(token['amount'],45);ok=dict(**fields,token=token['token'],amount=45,approved=True)
            result=self.api('skill_confirm',**ok)
            with self.assertRaises(s.Fault):self.api('skill_confirm',**ok)
            if code=='nano-banana':
                self.assertEqual(result['status'],'已交付');path,payload=self.posts[0]
                self.assertEqual(path,'/v1beta/models/nano-banana-3-4k:generateContent');self.assertEqual(payload['generationConfig']['imageConfig'],dict(aspectRatio='16:9',imageSize='4K'));self.assertEqual(len(payload['contents'][0]['parts'][0]['text']),8500)
            else:
                self.assertEqual(result['status'],'生成中');self.assertEqual(self.posts[-1][1]['prompt'],'a lighthouse --ar 16:9')
                with closing(s.db()) as c,patch.object(sk,'mj_image',return_value=('image/png',self.img)):
                    sk.follow(c,c.execute('select * from skill_orders where id=?',(result['id'],)).fetchone(),s.vault)
            st=self.api('state',room=rid);self.assertEqual(st['orders'][0]['status'],'已交付');self.assertIn(st['orders'][0]['source'],[m['id'] for m in st['messages']])
        self.assertEqual(len(self.posts),2);self.chat.assert_not_called()
    def test_explicit_work_skill(self):
        code=self.api('skill_save',title='色彩设计',body='只使用靛蓝和橙色',enabled=True)['code']
        self.edit([code,'预算核算','分镜设计','nano-banana'])
        b=self.api('state')['bots'][0]
        args=dict(body='@制片人 灯塔',models=[[b['id'],b['model'],b['revision']]],skillAgent=1)
        for bad in ['mj','nano-banana','独立审片','unknown',[],False]:
            with self.assertRaises(s.Fault):self.api('send',nonce='no',**args,skill=bad)
        with self.assertRaises(s.Fault):self.api('send',nonce='no',skill=code,**dict(args,skillAgent=2))
        with self.assertRaises(s.Fault):self.api('send',self.b,skill=code,nonce='not-owner',**args)
        self.chat.assert_not_called();self.chat.return_value='指导已应用'
        self.api('send',nonce='custom',skill=code,**args)
        prompt=self.chat.call_args.args[2];context=json.loads(prompt[1]['content'])
        self.assertEqual(context['selected_skill'],'色彩设计');self.assertEqual(context['skills'],[dict(name='色彩设计',instructions='只使用靛蓝和橙色')])
        self.assertNotIn(s.SKILLS['分镜设计'],prompt[0]['content']);self.assertNotIn('仅可为以下技能',str(prompt))
        self.api('send',nonce='legacy',skill='预算核算',**args)
        prompt=self.chat.call_args.args[2];self.assertIn(s.SKILLS['预算核算'],prompt[0]['content']);self.assertNotIn('只使用靛蓝',str(prompt))
        self.assertEqual(self.posts,[])
    def test_selected_native_guard(self):
        st=self.api('state');selection=[st['bots'][0]['revision'],st['skillProfile'],st['profiles'][0]['revision']]
        req=dict(source=0,agent=1,selection=selection,prompt='海面上的灯塔',code='nano-banana',ratio='16:9')
        with self.assertRaises(s.Fault):self.api('skill_quote',self.b,**req)
        with self.assertRaises(s.Fault):self.api('skill_quote',**dict(req,selection=['old',1,'old']))
        with self.assertRaises(s.Fault):self.api('skill_quote',**req,model='nano-banana-3-4k')
        with self.assertRaisesRegex(s.Fault,'没有下单'):self.api('skill_quote',**dict(req,code='mj'))
        with self.assertRaisesRegex(s.Fault,'首帧'):self.api('skill_quote',**dict(req,code='seedance'))
        q=self.api('skill_quote',**dict(req,code='seedance',frame='https://example.org/a.jpg'))
        self.assertEqual((q['ratio'],q['model']),('9:16',VIDEO));self.assertEqual(self.posts,[])
        self.edit(['nano-banana'])
        with self.assertRaises(s.Fault):self.api('skill_quote',**req)
        self.chat.assert_not_called()
    def test_video(self):
        f=self.root/'video.mp4';ff=imageio_ffmpeg.get_ffmpeg_exe()
        subprocess.run([ff,'-v','error','-f','lavfi','-i','testsrc2=size=180x320:rate=24:duration=5','-an','-c:v','libx264',str(f)],check=True)
        q=self.quote('seedance');self.assertEqual(q['amount'],188);self.assertEqual(self.api('skill_confirm',**q)['status'],'生成中')
        self.assertEqual(self.posts[0][1]['images'],['https://example.org/a.jpg']);self.assertEqual(self.posts[0][1]['duration'],5)
        with closing(s.db()) as c,patch.object(sk,'download',return_value=f.read_bytes()):
            for self.pending in (True,False):sk.follow(c,c.execute('select * from skill_orders').fetchone(),s.vault)
            self.assertEqual(c.execute('select status from skill_orders').fetchone()[0],'已交付')
            blobs=c.execute("select data from assets where kind='generation' order by id").fetchall();self.assertEqual(len(blobs),2);self.assertEqual(blobs[0][0],f.read_bytes())
            data=blobs[1][0];self.assertLess(data.index(b'moov'),data.index(b'mdat'));dest=self.root/'export.mp4';dest.write_bytes(data)
            info=subprocess.run([ff,'-hide_banner','-i',str(dest),'-map','0','-f','null','-'],capture_output=True,check=True).stderr
            for tag in (b'h264',b'yuv420p',b'aac',b'48000 Hz'):self.assertIn(tag,info)
            self.assertRegex(info,rb'frame=\s*120\b');self.assertEqual(len(self.posts),1)
    def ref_gateway(self,path,key='',payload=None):
        if path=='/api/log/token':return dict(success=True,data=[])
        if path=='/v1/images/generations' and payload and payload.get('prompt')=='测试未交付海面' and not getattr(self,'dropped',False):
            self.dropped=True;self.posts.append((path,payload));raise TimeoutError()
        if path==sk.EDIT_PATH and payload:
            self.posts.append((path,payload));return dict(data=[dict(b64_json=base64.b64encode(self.img).decode())])
        answer=self.gateway(path,key,payload)
        routes=['image-generation','image-edits']
        for model,n in self.caps.items():
            if path=='/v1/models':answer['data'].append(dict(id=model,supported_endpoint_types=routes))
            if path=='/api/pricing':
                answer['supported_endpoint']['image-edits']=dict(path=sk.EDIT_PATH,method='POST')
                answer['data'].append(dict(model_name=model,model_price=.3,quota_type=1,enable_groups=['high'],supported_endpoint_types=routes,billing_labels=['按次计费'],description=f'高级图像混合可融合至{n}张图像' if n else '图像编辑与多图融合'))
        return answer
    def fixtures(self):
        self.caps={'nano-banana-pro':14,'gemini-3-pro-image-preview-2k':2,'gemini-3-pro-image-preview-4k':1}
        self.remote.side_effect=self.ref_gateway
        buf=io.BytesIO();Image.new('RGB',(45,80),'red').save(buf,format='JPEG');return [self.img,buf.getvalue()]
    def manifest(self,files):return [dict(size=len(x),sha256=hashlib.sha256(x).hexdigest()) for x in files]
    def test_ref_migration(self):
        import sqlite3
        with closing(sqlite3.connect(':memory:')) as c:
            c.execute('create table skill_orders(id integer primary key,owner int,room int,status text,ratio text)')
            c.execute("insert into skill_orders values(1,1,1,'已交付','16:9')")
            sk.init(c);sk.init(c)
            self.assertEqual(c.execute('select id,status,ratio,ref_manifest from skill_orders').fetchall(),[(1,'已交付','16:9','[]')])
    def test_ref_policy(self):
        files=self.fixtures();req=dict(agent=1,source=0,code='nano-banana',prompt='按图1和图2搭配',model='nano-banana-pro')
        opts={x['model']:x['maxRefs'] for item in self.api('skill_catalog')['items'] if item['code']=='nano-banana' for x in item['options']}
        self.assertEqual(opts,{IMAGE:0,**self.caps})
        for count in (1,2,14):self.assertEqual(self.api('skill_quote',**req,refs=self.manifest(files[:1]*count))['refCount'],count)
        for bad in [dict(refs=self.manifest(files*8)),dict(model=IMAGE,refs=self.manifest(files)),dict(refs=[dict(size=sk.REF_BYTES+1,sha256='a'*64)]),dict(refs=[{}]),dict(refData=[]),dict(refs=self.manifest(files),prompt='长'*1001),dict(refs=self.manifest(files),code='seedance',model=VIDEO),dict(refs=self.manifest(files),model='')]:
            with self.assertRaises(s.Fault):self.api('skill_quote',**dict(req,**bad))
        self.caps[req['model']]=None
        with self.assertRaisesRegex(s.Fault,'未明确'):self.api('skill_quote',**req,refs=self.manifest(files))
        self.assertEqual(self.posts,[])
    def test_ref_order_integrity(self):
        files=self.fixtures();req=dict(agent=1,source=0,code='nano-banana',prompt='按图1和图2搭配',ratio='16:9',model='gemini-3-pro-image-preview-2k',refs=self.manifest(files))
        q=self.api('skill_quote',**req);data=[base64.b64encode(x).decode() for x in files]
        args=dict(req,approved=True,token=q['token'],amount=q['amount'],refData=data)
        for bad in [dict(refs=req['refs'][::-1]),dict(refData=data[::-1]),dict(refData=[]),dict(refData=[data[0],data[1][:-4]+'AAAA']),dict(ratio='1:1'),dict(prompt='换图'),dict(model='nano-banana-pro')]:
            with self.assertRaises(s.Fault):self.api('skill_confirm',**dict(args,**bad))
        with self.assertRaises(s.Fault):self.api('skill_confirm',self.b,**args)
        self.caps[req['model']]=1
        with self.assertRaises(s.Fault):self.api('skill_confirm',**args)
        self.caps[req['model']]=2
        self.assertEqual(self.posts,[]);self.assertEqual(self.api('state')['assets'],[])
        self.assertEqual(self.api('skill_confirm',**args)['status'],'已交付')
        with self.assertRaises(s.Fault):self.api('skill_confirm',**args)
        self.assertEqual(len(self.posts),1);self.assertEqual(self.api('state')['orders'][0]['refCount'],2)
        path,(boundary,body)=self.posts[0];self.assertEqual(path,sk.EDIT_PATH)
        msg=BytesParser(policy=default).parsebytes(f'Content-Type: multipart/form-data; boundary={boundary}\r\n\r\n'.encode()+body)
        parts={p.get_param('name',header='Content-Disposition'):p.get_payload(decode=True) for p in msg.iter_parts()}
        self.assertEqual(list(parts)[-2:],['image[0]','image[1]']);self.assertEqual(list(parts.values())[-2:],files)
        self.assertEqual(parts['prompt'].decode(),req['prompt']);self.assertEqual(parts['size'],b'2752x1536');self.assertEqual(parts['model'].decode(),req['model']);self.chat.assert_not_called()
    def test_ref_cancel_and_invalid_image(self):
        self.fixtures();req=dict(agent=1,source=0,code='nano-banana',model='nano-banana-pro',prompt='测试',refs=self.manifest([b'fake png']))
        q=self.api('skill_quote',**req);args=dict(req,approved=True,amount=q['amount'],token=q['token'],refData=[base64.b64encode(b'fake png').decode()])
        with self.assertRaisesRegex(s.Fault,'解码'):self.api('skill_confirm',**args)
        self.api('skill_cancel_quote',token=q['token'])
        with self.assertRaisesRegex(s.Fault,'已处理'):self.api('skill_confirm',**args)
        self.assertFalse(self.posts)
    def test_ref_full_batch(self):
        files=self.fixtures()*7
        req=dict(agent=1,source=0,code='nano-banana',prompt='保留全部图片顺序',model='nano-banana-pro',refs=self.manifest(files))
        with self.assertRaises(s.Fault):self.api('skill_quote',**dict(req,refs=self.manifest(files+[self.img])))
        q=self.api('skill_quote',**req);self.api('skill_confirm',**req,approved=True,token=q['token'],amount=q['amount'],refData=[base64.b64encode(b).decode() for b in files])
        self.assertEqual(len(self.posts),1);boundary,body=self.posts[0][1]
        msg=BytesParser(policy=default).parsebytes(f'Content-Type: multipart/form-data; boundary={boundary}\r\n\r\n'.encode()+body)
        attachments=[p for p in msg.iter_parts() if p.get_filename()]
        self.assertEqual([p.get_param('name',header='Content-Disposition') for p in attachments],[f'image[{i}]' for i in range(14)])
        self.assertEqual([p.get_payload(decode=True) for p in attachments],files)
    def test_ref_wire(self):
        files=self.fixtures();refs=sk.read_refs([base64.b64encode(b).decode() for b in files],self.manifest(files))
        order=dict(code='nano-banana',model='nano-banana-3-4k',ratio='16:9',prompt='hello')
        _,payload=sk.call_payload(order,refs);parts=payload['contents'][0]['parts'][1:]
        self.assertEqual([base64.b64decode(p['inline_data']['data']) for p in parts],files)
        _,mj=sk.call_payload(dict(order,code='mj'),refs);self.assertEqual(list(map(base64.b64decode,mj['base64Array'])),files)
        path,body=sk.call_payload(dict(order,model='nano-banana-pro'),refs[:1]);self.assertIn(b'name="image";',body[1])
        http=Mock();http.getresponse.return_value.status=200;http.getresponse.return_value.read.return_value=b'{}'
        with patch.object(sk.provider,'connection',return_value=(http,'')):WIRE_REQUEST(path,'offline',body)
        args=http.request.call_args.args;self.assertEqual(args[:3],('POST',sk.EDIT_PATH,body[1]));self.assertIn(body[0],args[3]['Content-Type'])
    def test_receipt_formats(self):
        b=base64.b64encode(self.img).decode();uri='data:image/png;base64,\n'+b
        for r in [dict(data=[dict(b64_json=uri)]),dict(candidates=[dict(content=dict(parts=[dict(thought=True,inlineData=dict(data='bad')),dict(inline_data=dict(data=uri))]))]),dict(choices=[dict(message=dict(images=[dict(image_url=dict(url=uri))]))]),dict(choices=[dict(message=dict(content='![pic]('+uri+')'))])]:
            self.assertEqual(sk.image(r),('image/png',self.img))
        for r in [dict(error='private'),dict(candidates=[dict(finishReason='IMAGE_SAFETY')]),dict(data=[dict(b64_json=b)]*2),dict(data=[dict(b64_json='invalid')]),dict(choices=[dict(message=dict(content='![pic](https://example.org/image.jpg)'))])]:
            with self.assertRaises(sk.ImageIssue):sk.image(r)
        buf=io.BytesIO();Image.new('RGB',(90,160),'red').save(buf,format='WEBP');data=buf.getvalue()
        http=Mock();resp=http.getresponse.return_value;resp.status=200;resp.read.return_value=data
        with patch.object(sk.provider,'connection',return_value=(http,'')):
            self.assertEqual(sk.image(dict(data=[dict(url='https://example.org/out.webp?exp=2')])),('image/webp',data))
            self.assertEqual(http.request.call_args.args,('GET','/out.webp?exp=2'));self.assertNotIn('Authorization',http.request.call_args.kwargs['headers'])
            resp.status=302
            with self.assertRaises(sk.ImageIssue):sk.image(dict(data=[dict(url='https://example.org/out.webp')]))
            self.assertEqual(http.request.call_count,2)
    def test_gemini_relay_single_image(self):
        url='https://cdn.openaicn.com/2026/dec/22/'+'a'*64+'.jpg'
        def receipt(text):
            return dict(candidates=[dict(finishReason='STOP',content=dict(role='model',parts=[dict(text=text)]))])
        md='![image]('+url+')'
        with patch.object(sk,'mj_image',return_value=('image/png',self.img)) as fetch:
            self.assertEqual(sk.image(receipt(md)),('image/png',self.img));fetch.assert_called_once_with(url)
            bad=[receipt(t) for t in [url,'look '+md,md+md,md.replace('https:','http:'),md.replace('.com/','.com.example/'),md.replace('.jpg','.jpg?k=1'),md.replace('/dec/','/../'),md.replace('/2026/','/a%2f/')]]
            bad.extend([dict(receipt(md),data=[dict(url=url)]),receipt(md),receipt(md),receipt(md)])
            bad[-3]['candidates'][0]['content']['role']='user'
            bad[-2]['candidates'][0]['finishReason']='MAX_TOKENS'
            bad[-1]['candidates'][0]['content']['parts'].append(dict(text=md))
            for record in bad:
                with self.assertRaises(sk.ImageIssue):sk.image(record)
            fetch.assert_called_once_with(url)
    def test_gemini_relay_recover_without_regeneration(self):
        url='https://cdn.openaicn.com/2026/dec/22/'+'b'*64+'.jpg'
        body=json.dumps(dict(candidates=[dict(finishReason='STOP',content=dict(role='model',parts=[dict(text='![image]('+url+')')]))])).encode()
        http=self.wire(body);q=self.quote()
        with patch.object(sk,'mj_image',side_effect=[TimeoutError(),('image/png',self.img)]) as fetch:
            order=self.api('skill_confirm',**q);self.assertEqual(order['status'],'结果待核对')
            self.assertTrue(self.api('state')['orders'][0]['recoverable'])
            self.assertEqual(self.api('skill_recover',target=order['id'])['status'],'已交付')
            info=self.api('state')['orders'][0];self.assertFalse(info['recoverable'])
            self.assertEqual(base64.b64decode(self.api('download',target=info['asset'])['data']),self.img)
            self.assertEqual(http.request.call_count,1);self.assertEqual(fetch.call_count,2)
    def wire(self,raw,status=200):
        http=Mock();resp=http.getresponse.return_value;resp.status=status;resp.read.return_value=raw
        resp.getheader.side_effect=lambda name:'request_12345' if name=='X-Oneapi-Request-Id' else None
        self.enterContext(patch.object(sk.provider,'connection',return_value=(http,'')))
        def fake(path,key='',payload=None):
            if payload is not None:return WIRE_REQUEST(path,key,payload)
            if path=='/api/log/token':return dict(success=True,data=self.logs)
            return self.gateway(path,key)
        self.remote.side_effect=fake;return http
    def test_paid_missing_and_recover(self):
        body=json.dumps(dict(data=[dict(b64_json=base64.b64encode(self.img).decode())])).encode()
        http=self.wire(body);q=self.quote()
        with patch.object(sk,'finish',side_effect=RuntimeError('private-db-info')):
            order=self.api('skill_confirm',**q)
        target=order['id'];self.assertEqual(order['status'],'结果待核对')
        info=self.api('state')['orders'][0];self.assertTrue(info['recoverable']);self.assertIn('未能保存',info['reason']);self.assertNotIn('private',str(info))
        self.assertEqual(info['request_id'],'request_12345');self.assertEqual(info['http'],200)
        with closing(s.db()) as c:
            enc=c.execute('select receipt from skill_trace').fetchone()[0];self.assertNotIn(body,enc);self.assertEqual(s.vault().decrypt(enc),body)
        self.logs=[dict(request_id='request_12345',model_name=IMAGE,quota=150000,type=2)]
        for op in ['skill_recover','skill_bill']:
            with self.assertRaises(s.Fault):self.api(op,self.b,target=target)
        self.assertEqual(self.api('skill_bill',target=target),dict(match='exact',request_id='request_12345',yuan='0.30'))
        self.logs*=2;self.assertEqual(self.api('skill_bill',target=target),dict(match='none'))
        self.assertEqual(self.api('skill_recover',target=target)['status'],'已交付')
        with self.assertRaises(s.Fault):self.api('skill_recover',target=target)
        info=self.api('skill_receipts')['items'][0];self.assertFalse(info['recoverable']);self.assertIsNone(info['reason']);self.assertEqual(http.request.call_count,1)
        self.assertEqual(base64.b64decode(self.api('download',target=info['asset'])['data']),self.img)
    def test_wire_error_redacted(self):
        http=self.wire(b'{"error":"sk-PRIVATE"}',429);q=self.quote();self.api('skill_confirm',**q)
        info=self.api('skill_receipts')['items'][0];self.assertEqual(info['http'],429);self.assertFalse(info['recoverable']);self.assertNotIn('PRIVATE',str(info));self.assertIn('非成功',info['reason'])
        with self.assertRaises(s.Fault):self.api('skill_confirm',**q)
        self.assertEqual(http.request.call_count,1)
    def test_legacy_bill_not_auto_closed(self):
        http=self.wire(b'not-json');q=self.api('skill_quote',agent=1,source=0,code='nano-banana',prompt='海面')
        o=self.api('skill_confirm',agent=1,source=0,code='nano-banana',approved=True,amount=q['amount'],token=q['token']);oid=o['id']
        self.assertEqual(o['status'],'结果待核对');self.assertTrue(self.api('state')['orders'][0]['recoverable'])
        with closing(s.db()) as c,c:
            c.execute('delete from skill_trace');start=c.execute('select m.stamp from messages m join skill_orders o on m.id=o.source').fetchone()[0]
            c.execute('update skill_orders set updated=?',(start+46,))
        self.logs=[dict(request_id='request_12345',model_name=IMAGE,quota=225000,type=2,other=json.dumps({'request_path':'/v1/images/generations'}),created_at=start+46,use_time=46)]
        self.assertEqual(self.api('skill_bill',target=oid),dict(match='candidate',yuan='0.45',request_id='request_12345'))
        self.logs[0]['use_time']=4;self.assertEqual(self.api('skill_bill',target=oid),dict(match='none'))
        self.assertEqual(self.api('state')['orders'][0]['status'],'结果待核对')
        with self.assertRaises(s.Fault):self.api('skill_recover',target=oid)
        self.assertEqual(http.request.call_count,1)
    def test_browser_skills(self):
        self.fixtures();self.send()
        with s.http.server.ThreadingHTTPServer(('127.0.0.1',0),s.Handler) as host:
            threading.Thread(target=host.serve_forever,daemon=True).start()
            try:subprocess.run(['node',str(s.ROOT/'verify_skills.cjs'),f'http://127.0.0.1:{host.server_port}/'],check=True,timeout=45)
            finally:host.shutdown()
        self.assertEqual(len(self.posts),5);self.assertEqual(self.posts[0][1]['prompt'],'灯塔与海浪');self.assertEqual(self.posts[2][0],sk.EDIT_PATH)
        self.assertEqual(self.api('state')['orders'][0]['status'],'结果待核对')
        self.assertEqual(self.chat.call_count,2)
