import sqlite3, tempfile, unittest, json
from pathlib import Path
from unittest.mock import patch,MagicMock
import provider as p,server as s

class Provider(unittest.TestCase):
 def setUp(self):
    tmp=tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup)
    patcher=patch.object(s,'DB',Path(tmp.name)/'db');patcher.start();self.addCleanup(patcher.stop)
    s.init();self.token=s.act(dict(op='register',handle='example',password='test-only',name='demo'))['_cookie']
 def act(self,op,**kw):return s.act(dict(op=op,**kw),self.token)
 def test_upgrade(self):
    from contextlib import closing
    with closing(sqlite3.connect(s.DB)) as c,c:
        c.execute('alter table configs drop column base');c.execute('insert into configs values(?,?,?)',(1,'legacy',s.vault().encrypt(b'legacy-test')))
    s.init();s.init();item=self.act('state')['profiles'][0];self.assertEqual(item['base'],'https://n.lconai.com/v1')
    with self.assertRaises(s.Fault):self.act('save_model',target=1,revision=item['revision'],base='https://new.example.org',key='',model='m')
    self.act('save_model',target=1,revision=item['revision'],base='https://new.example.org/compatible/v1/chat/completions',key='new-test',model='m')
    state=self.act('state');self.assertEqual(state['profiles'][0]['base'],'https://new.example.org/compatible/v1');self.assertNotIn('new-test',str(state))
 def test_settings_and_routes(self):
    base='https://api.example.org/v1';route={'base':base}
    self.assertEqual(self.act('state')['library'],[])
    self.act('save_model',base='https://api.example.org',model='m',key='key-test');self.act('save_agent',name='写手',bio='个人',profile=1)
    with patch.object(p,'connection') as connect:
        conn=MagicMock();connect.return_value=(conn,'/v1');r=conn.getresponse.return_value;r.status=200;r.read.return_value=b'{"data":[{"id":"m"}]}'
        self.assertEqual(self.act('list_models',target=1,**route)['models'],['m']);self.assertEqual(conn.request.call_args.args[:2],('GET','/v1/models'))
        with self.assertRaises(p.Fault):self.act('list_models',target=1,base='https://different.example.org')
        r.read.return_value=b'{"choices":[{"message":{"content":"ok"}}]}'
        room=self.act('private',target=1)['room'];self.assertEqual(room,self.act('private',target=1)['room'])
        self.act('send',room=room,models=[[1,'m',self.act('state')['library'][0]['revision']]],nonce='1',body='hello',**route)
        self.assertEqual(self.act('state',room=room)['messages'][-1]['body'],'ok')
        self.act('save_model',model='writer',base='https://staff.example.org',key='agent-key');self.act('save_agent',profile=2,name='作者',bio='写作');team=self.act('create',name='team',agents=[2])['room']
        for op in ('send','assign'):
            self.act(op,room=team,nonce=op,target=1,models=[[1,'writer',self.act('state',room=team)['bots'][-1]['revision']]],body='@作者 你好',**route)
            self.assertEqual(json.loads(conn.request.call_args.args[2])['model'],'writer');self.assertEqual(conn.request.call_args.args[:2],('POST','/v1/chat/completions'));connect.assert_called_with('https://staff.example.org/v1');self.assertEqual(conn.request.call_args.args[3]['Authorization'],'Bearer agent-key')
        self.assertEqual(conn.request.call_count,4)
 def test_network(self):
    for value in ['http://host.example.org','https://127.0.0.1','https://a.example.org?key=v','https://a.example.org/../test','https://example.org@other.example.org']:
        with self.assertRaises(p.Fault):p.normalize(value)
    with patch.object(p.socket,'getaddrinfo',return_value=[(None,None,None,None,('10.0.0.7',443))]):
        with self.assertRaises(p.Fault):p.connection('https://foo.example.org')
    with patch.object(p.socket,'getaddrinfo',return_value=[(None,None,None,None,('8.8.8.8',443))]),patch.object(p.socket,'create_connection') as dial:
        conn,path=p.connection('https://api.example.com');self.assertEqual(path,'/v1');conn._create_connection(('example.com',443),100,None);self.assertEqual(dial.call_args.args[0],('8.8.8.8',443))
