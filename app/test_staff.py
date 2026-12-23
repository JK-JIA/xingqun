import tempfile, unittest, sqlite3, json
from pathlib import Path
from contextlib import closing
from unittest.mock import patch
import server as s

class Staff(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup)
        p=patch.object(s,'DB',Path(tmp.name)/'staff.db');p.start();self.addCleanup(p.stop)
        s.init()
        self.u,self.v=[s.act(dict(op='register',handle=n,name=n,password='test-only'))['_cookie'] for n in ['alice','bob']]
        self.info=dict(name='策划',bio='规划选题',custom='每次给三个选题',skills=['文案创作'])
    def call(self,op,room=0,user=None,**kw):
        return s.act(dict(op=op,room=room,**kw),user or self.u)
    def send(self,r,text,user=None):
        b=self.call('state',r,user)['bots'][0]
        return self.call('send',r,user,body=text,nonce=text,models=[[b['id'],b.get('model'),b['revision']]])
    def test_reuse_and_grants(self):
        self.assertFalse(self.call('state')['groups'])
        self.info['profile']=self.call('save_model',model='mx',base='https://writer.example.org',key='demo-only')['profile']
        a=self.call('save_agent',**self.info)['agent']
        self.call('request',handle='bob');self.call('answer',user=self.v,target=1,accept=True)
        dm=self.call('private',target=a)['room']
        one,two=[self.call('create',agents=[a],friends=[2],name=n)['room'] for n in ['甲组','乙组']]
        for x in (one,two):self.call('respond',x,self.v,accept=True)
        b=self.call('state',one)['bots'][0]
        self.call('share_agent',one,target=b['id'],revision=b['revision'],shared=True)
        self.assertTrue(self.call('state',one,self.v)['bots'][0]['usable'])
        self.assertFalse(self.call('state',two,self.v)['bots'][0]['usable'])
        self.assertFalse(self.call('state',dm,self.v)['group'])
        self.assertNotIn('每次给三个选题',str(self.call('state',one,self.v)))
        with self.assertRaises(s.Fault):self.call('private',user=self.v,target=a)
        with self.assertRaises(s.Fault):self.call('create',user=self.v,agents=[a],name='未知')
        with self.assertRaises(s.Fault):self.send(two,'@策划 禁止',self.v)
        self.call('task',one,body='甲专用任务')
        f=self.call('upload',one,name='notes.txt',data='YWJj')['asset']
        with self.assertRaises(s.Fault):self.call('download',two,target=f)
        with patch.object(s,'gateway',return_value='完成') as g:
            self.send(dm,'私人问题'); self.send(one,'@策划 甲组问题',self.v);self.send(two,'@策划 乙组问题')
            self.assertEqual(g.call_count,3)
            self.assertIn('甲专用任务',str(g.call_args_list[1]));self.assertNotIn('私人问题',str(g.call_args_list[1]));self.assertNotIn('甲组问题',str(g.call_args));self.assertNotIn('甲专用任务',str(g.call_args))
            for call in g.call_args_list:self.assertEqual(call.args[0],'demo-only');self.assertIn('每次给三个选题',str(call))
            rev=self.call('state')['library'][0]['revision']
            self.call('save_agent',target=a,revision=rev,**dict(self.info,name='主策划'))
            self.call('save_model',target=1,revision=self.call('state')['profiles'][0]['revision'],base='https://writer.example.org',model='mx',key='new-test')
            self.assertFalse(self.call('state',one,self.v)['bots'][0]['usable'])
            self.call('delbot',one,target=b['id']);self.assertFalse(self.call('state',one)['bots'])
            self.send(two,'@主策划 修改后');self.assertEqual(g.call_args.args[0],'new-test')
            self.send(dm,'继续私聊');self.assertEqual(g.call_args.args[0],'new-test')
        self.call('delete_agent',target=a,revision=self.call('state')['library'][0]['revision'])
        self.assertFalse(self.call('state',two)['bots']);self.assertTrue(self.call('state',dm)['messages'])
        with self.assertRaises(s.Fault):self.call('send',dm,body='继续',nonce='archive')
    def test_old_placeholder(self):
        with closing(s.db()) as c,c:
            c.execute("insert into rooms(id,name) values(1,'新对话')")
            c.execute("insert into members(room,uid,role) values(1,1,'owner')")
            c.execute('insert into personal(room,uid) values(1,1)')
        s.init();self.assertFalse(self.call('state')['groups'])
        with self.assertRaises(s.Fault):self.call('upload',1,name='notes.txt',data='YWJj')
        with closing(s.db()) as c,c:c.execute("insert into messages(room,body,uid,kind) values(1,'有内容',1,'person')")
        self.assertEqual(self.call('state')['messages'][0]['body'],'有内容')
    def test_pre_staff_schema(self):
        with closing(s.db()) as c,c:
            for idx in ['seat','staff_rooms','dm_owner']:c.execute('drop index '+idx)
            for col in ['agent','allow_team','grant_rev']:c.execute('alter table bots drop column '+col)
            c.execute('alter table personal drop column agent');c.execute('drop table staff')
            c.executescript("""insert into rooms(id,name) values(1,'旧记录'),(2,'旧群');
            insert into members(room,uid,role) values(1,1,'owner'),(2,1,'owner'),(2,2,'admin');
            insert into personal values(1,1);
            insert into messages(room,uid,sender,kind,body) values(1,1,'alice','person','历史消息');
            insert into bots values(7,2,'老员工','编辑','old','[]','');
            insert into tasks(id,room,body,owner) values(3,2,'排版',1);
            insert into deliveries values(3,7,'待验收','原稿',1);""")
            key=s.vault().encrypt(b'migration-test')
            c.execute("insert into configs values(1,'legacy',?,'https://test.example.org/v1')",(key,))
            c.execute("insert into bot_connections values(7,2,'https://test.example.org/v1',?,1,1,'rev')",(key,))
        s.init();s.init()
        dm=self.call('state',1);team=self.call('state',2)
        self.assertEqual(len(dm['library']),1);self.assertEqual(dm['messages'][0]['body'],'历史消息')
        self.assertEqual(team['tasks'][0]['bot'],team['bots'][0]['id']);self.assertEqual(team['tasks'][0]['result'],'原稿')
        self.assertTrue(team['bots'][0]['usable']);self.assertFalse(team['bots'][0]['mine'])
        with patch.object(s,'gateway',return_value='ok') as g:
            self.send(1,'个人');self.assertEqual(g.call_args.args[0],'migration-test')
            self.send(2,'@老员工 检查');self.assertEqual(g.call_args.args[0],'migration-test')
        self.call('role',2,target=2);self.assertFalse(self.call('state',2)['bots']);self.assertEqual(self.call('state',2,self.v)['library'][0]['id'],7)
        migrated=self.call('state',2,self.v)['library'][0]
        with self.assertRaises(s.Fault):self.call('delete_agent',user=self.v,target=7,revision='outdated')
        self.call('delete_agent',user=self.v,target=7,revision=migrated['revision'])
        self.assertFalse(self.call('state',2,self.v)['library'])
        self.assertEqual(self.call('state',2)['tasks'][0]['result'],'原稿')
        with closing(s.db()) as c:self.assertEqual(c.execute('pragma quick_check').fetchone()[0],'ok')
