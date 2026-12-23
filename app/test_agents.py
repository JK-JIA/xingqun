import json, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
from contextlib import closing
import server as s

class Agents(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        p=patch.object(s,'DB',Path(tmp.name)/'sandbox.db');p.start();self.addCleanup(p.stop)
        s.init()
        self.a,self.b=[s.act(dict(op='register',name=n,handle=n,password='test-only'))['_cookie'] for n in ('aaa','bbb')]
        self.act('create',name='work');self.add(name='项目助理',bio='任务',model='test-assistant',base='https://team.example.org',key='qa-only',skills=['任务拆解'])
        self.act('request',handle='bbb');self.act('answer',self.b,target=1,accept=True)
        self.act('invite',target=2);self.act('respond',self.b,accept=True)
        self.writer=dict(name='作者',bio='写作',skills=[],base='https://writer.example.org',key='test-key-one',model='mx')
        self.checker=dict(name='审核员',bio='审核',skills=[],base='https://check.example.org',key='test-key-two',model='my')
        self.add(**self.checker);self.add(**self.writer)
    def add(self,model,base,key,**kw):
        pid=self.act('save_model',base=base,key=key,model=model)['profile']
        aid=self.act('save_agent',profile=pid,**kw)['agent']
        self.act('attach_agents',agents=[aid])
    def act(self,op,who=None,**kw):return s.act(dict({'room':1,'op':op},**kw),who or self.a)
    def sig(self,i):
        b=self.act('state')['bots'][i-1];return [b['id'],b.get('model'),b['revision']]
    def update(self,i,**kw):
        if 'shared' in kw:return self.act('share_agent',target=i,revision=self.sig(i)[2],shared=kw['shared'])
        fields=dict(self.writer if i==3 else self.checker,target=i,revision=self.act('state')['profiles'][i-1]['revision']);fields.update(kw);return self.act('save_model',**fields)
    def test_sequence(self):
        with patch.object(s,'gateway',side_effect=['第一轮初稿','已审核']) as g:
            self.act('send',nonce='abc',body='@作者、@审核员 依次工作 @作者',models=[self.sig(3),self.sig(2)])
            self.assertEqual([(c.args[:2],c.kwargs['base']) for c in g.call_args_list],[(('test-key-one','mx'),'https://writer.example.org/v1'),(('test-key-two','my'),'https://check.example.org/v1')]);self.assertIn('第一轮初稿',str(g.call_args.args[2]))
            self.assertEqual([m['body'] for m in self.act('state')['messages'][-2:]],['第一轮初稿','已审核'])
    def test_scope(self):
        data=self.act('state',self.b);self.assertNotIn('test-key',str(data));self.assertFalse(data['bots'][-1]['usable']);self.assertNotIn('base',data['bots'][-1]);self.assertNotIn('test-key',str(self.act('state')))
        with self.assertRaises(s.Fault):self.act('assign',self.b,target=3,nonce='r',body='test',models=[self.sig(3)])
        old=self.sig(3);self.update(3,shared=True,key='')
        with self.assertRaises(s.Fault):self.act('assign',self.b,target=3,nonce='s',body='test',models=[old])
        with patch.object(s,'gateway',return_value='ok') as g:
            self.act('assign',self.b,target=3,nonce='r',body='test',models=[self.sig(3)]);self.assertEqual(g.call_args.args[0],'test-key-one')
        self.act('role',target=2)
        with self.assertRaises(s.Fault):self.act('bot_models',self.b,target=3,base=self.writer['base'])
        with self.assertRaises(s.Fault):self.act('bot',self.b,target=3,revision=self.sig(3)[2],**self.writer)
    def test_keys(self):
        self.act('save_model',base=self.writer['base'],key='personal-only',model='solo');self.act('save_agent',name='私聊助手',bio='个人',profile=4)
        with self.assertRaises(s.Fault):self.update(3,key='',base='https://new.example.org')
        with self.assertRaises(s.Fault):self.act('list_models',target=0,base=self.writer['base'])
        with patch.object(s.provider,'request',return_value={'data':[{'id':'mx'}]}) as req:
            self.act('list_models',target=3,base=self.writer['base']);req.assert_called_once_with('https://writer.example.org/v1','test-key-one')
        self.update(3,key='updated-key',enabled=False)
        with self.assertRaises(s.Fault):self.act('send',nonce='one',body='@作者 开始',models=[self.sig(3)])
        with self.assertRaises(s.Fault):self.act('disconnect_bot',target=3,revision=self.sig(3)[2])
        with self.assertRaises(s.Fault):self.act('send',nonce='two',body='@作者 开始',models=[self.sig(3)])
        with closing(s.db()) as c:self.assertEqual(c.execute('select count(*) from profiles').fetchone()[0],4)
    def test_browser_handoff(self):
        import subprocess, threading
        calls=[]
        def gateway(base,key,payload=None):
            tag=base.split('/')[2].split('.')[0]
            self.assertEqual(key,'sample-'+tag)
            if not payload:return {'data':[{'id':tag+'-model'}]}
            self.assertEqual(payload['model'],tag+'-model')
            if calls:self.assertNotIn('只在私聊中',str(payload))
            calls.append(tag)
            import time
            time.sleep(1.65)
            if tag=='review':self.assertIn('剧本初稿',str(payload))
            return {'choices':[{'message':{'content':'剧本初稿' if tag=='writer' else '复审完成'}}]}
        with patch.object(s.provider,'request',side_effect=gateway),s.http.server.ThreadingHTTPServer(('127.0.0.1',0),s.Handler) as host:
            threading.Thread(target=host.serve_forever,daemon=True).start()
            try:subprocess.run(['node',str(s.ROOT/'verify_agents.cjs'),f'http://127.0.0.1:{host.server_port}/'],check=True,timeout=50)
            finally:host.shutdown()
        self.assertEqual(calls,['writer','writer','review'])
    def test_progress_and_privacy(self):
        import douyin
        params=dict(nonce='link-status',body='@作者 https://v.douyin.com/WZds8zr0p2I/',models=[self.sig(3)])
        def obtain(link,*,progress):
            self.assertEqual(self.act('state')['activity'][0]['stage'],'正在解析抖音分享链接')
            progress('正在获取抖音视频')
            self.assertEqual(self.act('state')['activity'][0]['stage'],'正在获取抖音视频')
            self.assertFalse(self.act('state',self.b)['activity'])
            with self.assertRaises(s.Fault):self.act('send',**params)
            self.assertEqual(len(self.act('state')['activity']),1)
            return '7712025946996538481',b'test-video',20,20
        def gateway(*args,**kwargs):
            state=self.act('state',self.b)
            item=state['activity'][0]
            self.assertEqual(item['name'],'作者')
            self.assertIn('原视频',item['stage'])
            self.assertEqual(state['messages'][-1]['nonce'],item['nonce'])
            self.assertFalse(self.act('state',room=999).get('activity'))
            return '成功'
        with patch.object(douyin,'obtain',side_effect=obtain),patch.object(s.vision,'frames',return_value=[dict(type='text',text='0s'),dict(type='image_url',image_url={'url':'sample'})]),patch.object(s,'gateway',side_effect=gateway) as g:
            self.act('send',**params)
            self.assertEqual(g.call_count,1)
            self.assertIn('成功',self.act('state')['messages'][-1]['body'])
        self.assertFalse(self.act('state')['activity'])
        params['nonce']='link-fail'
        with patch.object(douyin,'obtain',side_effect=s.Fault('获取失败')),patch.object(s,'gateway') as g:
            with self.assertRaisesRegex(s.Fault,'未调用模型'):self.act('send',**params)
            g.assert_not_called()
        self.assertFalse(self.act('state')['activity'])
    def test_failure(self):
        with patch.object(s,'gateway',side_effect=TimeoutError()) as g:
            self.act('send',nonce='z',body='@作者 @审核员 工作',models=[self.sig(3),self.sig(2)]);self.assertEqual(g.call_count,1)
            self.assertIn('已停止',self.act('state')['messages'][-1]['body'])
