import tempfile,subprocess,io,unittest,base64
from pathlib import Path
from unittest.mock import patch
import server,vision
class Chat(unittest.TestCase):
 def test_chat(self):
    import imageio_ffmpeg
    from PIL import Image
    with tempfile.TemporaryDirectory() as tmp,patch.object(server,'DB',Path(tmp)/'test.db'):
        server.init()
        token=server.act(dict(op='register',handle='alice',password='test-password',name='测试'))['_cookie']
        def run(op,**kw):return server.act(dict(op=op,room=1,**kw),token)
        run('save_model',base='https://api.example.com',model='demo',key='test-only-key');run('save_agent',name='视觉',bio='分析',profile=1);run('private',target=1);self.assertNotIn('test-only-key',str(run('state')))
        with self.assertRaises(server.Fault):run('invite',target=2)
        buf=io.BytesIO();Image.new('RGB',(128,128),'red').save(buf,'PNG')
        file=Path(tmp)/'test.mp4'
        subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(),'-loglevel','error','-f','lavfi','-i','testsrc=size=320x240:rate=12','-t','4','-pix_fmt','yuv420p',str(file)],check=True)
        def send(n,asset=None):run('send',base='https://api.example.com/v1',nonce=str(n),body='分析',models=[[1,'demo',run('state')['library'][0]['revision']]],asset=asset)
        with patch.object(server,'gateway',return_value='回复') as mock:
            send(1);self.assertEqual(mock.call_count,1)
            image=run('upload',name='图.png',data=base64.b64encode(buf.getvalue()))['asset'];send(2,image);self.assertIn('data:image/jpeg',str(mock.call_args))
            movie=run('upload',name='视频.mp4',data=base64.b64encode(file.read_bytes()))['asset'];send(3,movie);self.assertIn('data:video/mp4',str(mock.call_args))
            content=mock.call_args.args[2][-1]['content']
            self.assertEqual(sum(x['type']=='image_url' for x in content),12)
            self.assertEqual(sum(x['type']=='video_url' for x in content),1)
            mock.side_effect=[vision.UnsupportedVideo(),'ok'];send(4,movie);self.assertEqual(mock.call_count,5);self.assertIn('时序抽帧',run('state')['messages'][-1]['body']);print(run('state')['messages'][-1]['body'])
            mock.side_effect=TimeoutError();send(5,movie);self.assertEqual(mock.call_count,6)
            with self.assertRaises(server.sqlite3.IntegrityError):send(5,movie)
            self.assertEqual(mock.call_count,6)
 def test_missing_media_not_success(self):
    with self.assertRaisesRegex(vision.MediaError,'无需重新上传'):
        vision.checked_reply('视频','我无法访问这个链接，请直接上传视频给我。')
    self.assertIn('小狗',vision.checked_reply('视频','无法读取视频声音，根据采样画面，约 2 秒时小狗起身。'))
if __name__=='__main__':unittest.main()
