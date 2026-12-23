import tempfile,threading,subprocess,server as s,unittest
from unittest.mock import patch
class Team(unittest.TestCase):
 def setUp(self):
    t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);orig=s.DB;self.addCleanup(setattr,s,'DB',orig);s.DB=s.Path(t.name)/'test.sqlite';s.init()
 def test_roles(self):
    def run(op,session='',**d):return s.act(dict(op=op,**d),session)
    a,b,c=[run('register',handle=x,name=x,password='test-password')['_cookie'] for x in ['aaa','bbb','ccc']]
    run('create',a,name='alpha');run('create',a,name='beta');run('request',a,handle='bbb');run('answer',b,target=1,accept=True);run('invite',a,room=1,target=2);run('respond',b,room=1,accept=True)
    self.assertEqual(len(run('state',b)['groups']),1);self.assertFalse(run('state',c,room=1)['group']);self.assertRaises(s.Fault,run,'settings',b,room=1,name='xxx');run('role',a,room=1,target=2)
    run('save_model',b,model='model-edit',base='https://staff.example.com',key='staff-key');run('save_agent',b,name='编辑',bio='编辑',profile=1,skills=['文案创作'],custom='写三版')
    run('attach_agents',b,room=1,agents=[1]);run('share_agent',b,room=1,target=1,shared=True,revision=run('state',b,room=1)['bots'][0]['revision']);self.assertRaises(s.Fault,run,'transfer',b,room=1,target=2)
    run('save_model',a,base='https://api.example.com',key='test-key',model='demo');run('save_agent',a,name='个人',bio='个人',profile=2)
    with patch.object(s,'gateway',return_value='ok') as ai:
        run('send',a,room=1,body='@编辑 开工',nonce='one',models=[[1,'model-edit',run('state',a,room=1)['bots'][-1]['revision']]],base='https://api.example.com/v1');self.assertIn('写三版',str(ai.call_args));self.assertEqual(run('state',b,room=1)['messages'][-1]['body'],'ok')
    fid=run('upload',a,room=1,name='test.txt',data='YWJj')['asset'];self.assertEqual(run('download',b,room=1,target=fid)['data'],'YWJj');self.assertRaises(s.Fault,run,'download',c,room=1,target=fid)
    run('transfer',a,room=1,target=2);run('remove',b,room=1,target=1);self.assertFalse(run('state',a,room=1)['group']);self.assertRaises(s.Fault,run,'download',a,room=1,target=fid);run('logout',b);self.assertTrue(run('state',b)['login']);self.assertIn('_cookie',run('login',handle='bbb',password='test-password'))
 def test_group_lifecycle(self):
    def run(op,who='',room=1,**kw):return s.act(dict(op=op,room=room,**kw),who)
    a,b,c=[run('register',handle=x,name=x,password='test-password')['_cookie'] for x in ['aaa','bbb','ccc']]
    run('create',a,name='项目');run('create',a,name='另外一个群')
    for uid,n,t in [(2,'bbb',b),(3,'ccc',c)]:
        run('request',a,handle=n);run('answer',t,target=1,accept=True);run('invite',a,target=uid)
    run('respond',b,accept=True);run('role',a,target=2)
    run('save_model',a,base='https://example.org',key='test-model',model='demo');run('save_agent',a,name='制片人',bio='拍摄',profile=1);run('attach_agents',a,agents=[1])
    fid=run('upload',a,name='demo.txt',data='YWJj')['asset']
    def recent():return run('state',a)['group']['recent']
    first=recent();run('hide_chat',b,recent=first);self.assertFalse(run('state',b)['groups']);self.assertEqual(run('state',b)['hiddenChats'],[{'id':1,'name':'项目'}]);self.assertTrue(run('state',a)['group'])
    run('restore_chat',b);self.assertEqual(run('download',b,target=fid)['data'],'YWJj');run('hide_chat',b,recent=first)
    run('send',a,nonce='new',body='新消息');self.assertEqual(run('state',b)['group']['unread'],1)
    self.assertRaises(s.Fault,run,'hide_chat',b,recent=first)
    self.assertRaises(s.Fault,run,'dissolve',b,recent=recent(),confirmName='项目')
    self.assertRaises(s.Fault,run,'dissolve',a,recent=recent(),confirmName='错名')
    self.assertRaises(s.Fault,run,'dissolve',a,recent=first,confirmName='项目')
    bot=run('state',a)['bots'][0];calls=[]
    def active(*args,**kwargs):
        with self.assertRaisesRegex(s.Fault,'正在工作'):run('dissolve',a,recent=recent(),confirmName='项目')
        calls.append(1);return '完成'
    with patch.object(s,'gateway',side_effect=active):
        run('assign',a,target=1,nonce='job',body='任务',models=[[1,'demo',bot['revision']]])
    self.assertEqual(calls,[1]);run('hide_chat',b,recent=recent());run('dissolve',a,recent=recent(),confirmName='项目')
    for who in [a,b]:
        st=run('state',who);self.assertIsNone(st['group']);self.assertFalse(st['hiddenChats'])
        self.assertRaises(s.Fault,run,'download',who,target=fid);self.assertRaises(s.Fault,run,'restore_chat',who)
        self.assertRaises(s.Fault,run,'send',who,body='测试',nonce='test')
    self.assertRaises(s.Fault,run,'respond',c,accept=True);self.assertFalse(run('state',c)['invitations'])
    self.assertEqual(run('state',a,2)['group']['name'],'另外一个群');self.assertEqual(run('state',a)['library'][0]['rooms'],0)
    dm=run('private',a,target=1)['room'];self.assertRaises(s.Fault,run,'dissolve',a,dm,confirmName='新对话');self.assertRaises(s.Fault,run,'hide_chat',a,dm)
    with s.closing(s.db()) as db:
        self.assertEqual(db.execute('select data from assets where id=?',(fid,)).fetchone()[0],b'abc')
        self.assertEqual(db.execute('select count(*) from dissolved_rooms').fetchone()[0],1)
 def test_assignment(self):
    token=s.act(dict(op='register',handle='test',name='test',password='testing1234'))['_cookie']
    def run(op,**kw):return s.act(dict(room=1,op=op,**kw),token)
    run('create',name='test')
    run('save_model',base='https://writers.example.org',key='agent-test',model='writer');run('save_agent',name='作者',profile=1,skills=['文案创作'],bio='写作');run('attach_agents',agents=[1])
    run('save_model',base='https://api.example.com',key='test-key',model='demo');run('save_agent',name='个人',bio='个人',profile=2)
    params=dict(target=1,body='写标题',nonce='abc',base='https://api.example.com/v1',models=[[1,'writer',run('state')['bots'][-1]['revision']]])
    with patch.object(s,'gateway',return_value='标题样本') as g:
        run('assign',**params)
        self.assertRaises(s.sqlite3.IntegrityError,run,'assign',**params)
        self.assertEqual(g.call_count,1)
        items=run('state')['tasks'];self.assertEqual(len(items),1);self.assertEqual(items[0]['result'],'标题样本')
        run('toggle',target=1)
        g.side_effect=TimeoutError();params['nonce']='def';run('assign',**params)
        self.assertEqual(run('state')['tasks'][0]['status'],'待核对');self.assertRaises(s.Fault,run,'toggle',target=2)
 def test_browser(self):
    with patch.object(s,'gateway',side_effect=lambda k,m,p,**kw:p[-1]['content']),s.http.server.ThreadingHTTPServer(('127.0.0.1',0),s.Handler) as host:
        threading.Thread(target=host.serve_forever,daemon=True).start()
        try:subprocess.run(['node',str(s.ROOT/'verify.cjs'),f'http://127.0.0.1:{host.server_port}/'],check=True,timeout=70)
        finally:host.shutdown()
if __name__=='__main__':unittest.main()
