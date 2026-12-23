import base64,json,tempfile,unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
import server as s
import crew

class Workspace(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        patcher=patch.object(s,'DB',Path(tmp.name)/'sample.db');patcher.start();self.addCleanup(patcher.stop)
        s.init()
        self.a,self.b=[s.act(dict(op='register',handle=n,name=n,password='test-user'))['_cookie'] for n in ('admin','test')]
        self.profile=dict(model='gpt-6.3-astra',base='https://team.example.org',key='mock-key-1')
        self.call('save_model',**self.profile)
        self.call('save_agent',profile=1,name='项目助理',bio='协作')
        self.call('create',name='a',agents=[1])
    def call(self,op,room=1,who=None,**kwargs):
        return s.act(dict(op=op,room=room,**kwargs),who or self.a)
    def setup_crew(self):
        with closing(s.db()) as c,c:
            for _ in range(2):self.assertEqual(crew.provision(c,'admin',1,'a'),1)
        self.assertEqual(len(self.call('state')['bots']),3)
    def test_crew_and_files(self):
        self.setup_crew();state=self.call('state');self.assertTrue(all(not b['shared'] for b in state['bots']))
        self.assertEqual(state['workspace']['name'],'a');self.assertEqual(state['profiles'][0]['uses'],3)
        self.call('request',handle='test');self.call('answer',who=self.b,target=1,accept=True);self.call('invite',target=2);self.call('respond',who=self.b,accept=True)
        self.call('preferences',shortcut='ctrl',threshold=82)
        file=self.call('upload',who=self.b,name='分镜.txt',data=base64.b64encode('取景原稿'.encode()))['asset']
        def use(i,fid,op='send',room=1):
            b=self.call('state',room)['bots'][i]
            self.call(op,room,body='@'+b['name']+' 检查',target=b['id'],asset=fid,nonce=str(fid)+'-'+str(room),models=[[b['id'],b['model'],b['revision']]])
        with patch.object(s,'gateway',side_effect=['镜头原稿'+('甲'*900)+'最后一行','退回修改']) as g:
            use(1,file);self.assertIn('取景原稿',str(g.call_args));self.assertIn('在途最高占款',str(g.call_args))
            result=self.call('state',who=self.b)['assets'][0];self.assertEqual(result['kind'],'ai')
            use(2,result['id'],'assign');self.assertIn('最后一行',json.loads(g.call_args.args[2][-1]['content'])['workspace_file']['text']);self.assertIn('82 分',str(g.call_args));self.assertIn('独立审核员',str(g.call_args))
            s.init();s.init();data=self.call('state',who=self.b);self.assertEqual(len(data['assets']),3);self.assertEqual(data['assets'][0]['kind'],'delivery');self.assertEqual(data['profiles'],[])
            self.assertFalse({'custom','skills','protocol','profile','model','host'} & data['bots'][1].keys())
            other=self.call('create',name='b',agents=[2])['room'];dm=self.call('private',target=2)['room']
            for rid in (other,dm):
                self.assertFalse(self.call('state',rid)['assets'])
                with self.assertRaises(s.Fault):use(0,result['id'],room=rid)
            self.assertEqual(g.call_count,2)
    def test_ownership_and_versions(self):
        self.setup_crew();st=self.call('state');p=st['profiles'][0];bot=st['bots'][0]
        with self.assertRaises(s.Fault):self.call('save_agent',who=self.b,profile=1,name='abc',bio='abc')
        with self.assertRaises(s.Fault):self.call('delete_model',target=1,revision=p['revision'])
        for op in ('bot','disconnect_bot','bot_models'):
            with self.assertRaises(s.Fault):self.call(op,target=1,revision=bot['revision'])
        for item in st['bots']:self.call('share_agent',target=item['id'],shared=True,revision=item['revision'])
        old=self.call('state')['bots'][0]
        self.call('save_model',target=1,revision=p['revision'],**dict(self.profile,key='mock-key-2'))
        self.assertFalse(any(b['shared'] for b in self.call('state')['bots']))
        with self.assertRaises(s.Fault):self.call('send',body='@项目助理 开始',nonce='one',models=[[old['id'],old['model'],old['revision']]])
        with self.assertRaises(s.Fault):self.call('save_model',target=1,revision=p['revision'],**self.profile)
        self.call('delete_agent',target=1,revision=self.call('state')['library'][0]['revision']);self.assertEqual(self.call('state')['profiles'][0]['uses'],2)
    def test_legacy_distinct_keys(self):
        with closing(s.db()) as c,c:
            for name,key in [('甲','mock-key-1'),('乙','mock-key-2')]:
                row=c.execute("insert into staff(owner,name,model,skills,version) values(1,?,'gpt-6.3-astra','[]','v')",(name,))
                c.execute("insert into bot_connections values(?,1,'https://team.example.org/v1',?,0,1,'old')",(row.lastrowid,s.vault().encrypt(key.encode())))
        s.init();s.init();data=self.call('state');self.assertEqual([a['profile'] for a in data['library']],[1,1,2]);self.assertNotIn('mock-key-',str(data))
        with closing(s.db()) as c:self.assertEqual(c.execute('pragma quick_check').fetchone()[0],'ok')
    def test_release_rehearsal(self):
        # Same model ID on two connections, with a different mock key on each.
        with closing(s.db()) as c,c:
            c.execute("insert into staff(owner,name,model,skills,version) values(1,'星群助手','gpt-6.3-astra','[]','v2')")
            c.execute('update staff set profile=null')
            c.execute('delete from profiles')
            for i in [1,2]:
                c.execute("insert into bot_connections values(?,1,'https://team.example.org/v1',?,0,1,'v')",(i,s.vault().encrypt(f'mock-key-{i}'.encode())))
            c.execute('update rooms set id=4 where id=1')
            for t in ['members','messages','bots']:c.execute(f'update {t} set room=4 where room=1')
        for _ in range(2):
            s.init()
            with closing(s.db()) as c,c:crew.provision(c,'admin',4,'a')
        data=self.call('state',4)
        self.assertEqual([b['name'] for b in data['bots']],['项目助理','制片人','审核员'])
        self.assertEqual([a['name'] for a in data['library']],['项目助理','星群助手','制片人','审核员'])
        self.assertEqual([p['uses'] for p in data['profiles']],[3,1]);self.assertEqual(len(data['messages']),1)
        with patch.object(s,'gateway',side_effect=['测试方案','证据不足']) as g:
            self.call('send',room=4,nonce='crew',body='@制片人 分析 @审核员 核对',models=[[b['id'],b['model'],b['revision']] for b in data['bots'][1:]])
            self.assertEqual([v.args[0] for v in g.call_args_list],['mock-key-1','mock-key-1'])
            self.assertIn('测试方案',str(g.call_args));self.assertIn('70 分',str(g.call_args))
    def test_crew_preserves_user_edits(self):
        self.setup_crew();a=self.call('state')['library'][1];self.call('save_agent',target=a['id'],revision=a['revision'],profile=1,name=a['name'],bio='修改',custom='新规则')
        with self.assertRaises(ValueError),closing(s.db()) as c,c:crew.provision(c,'admin',1,'a')
        self.assertEqual(self.call('state')['library'][1]['custom'],'新规则')
