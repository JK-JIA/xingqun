import base64,io,re,subprocess,tempfile,threading
from pathlib import Path

class UnsupportedVideo(Exception): pass
class MediaError(Exception): pass
slots=threading.BoundedSemaphore(2)

def encode(mime,raw):
    return 'data:'+mime+';base64,'+base64.b64encode(raw).decode()

def photo(raw):
    from PIL import Image,ImageOps
    with Image.open(io.BytesIO(raw),formats=['JPEG','PNG']) as im:
        if im.width*im.height>24000000:raise MediaError('请上传 2400 万像素以内的图片')
        im.thumbnail((1920,1920));buf=io.BytesIO();ImageOps.exif_transpose(im).convert('RGB').save(buf,'JPEG',quality=90)
        return dict(type='image_url',image_url=dict(url=encode('image/jpeg',buf.getvalue())))

def frames(raw):
    import imageio_ffmpeg
    with tempfile.TemporaryDirectory() as tmp:
        file=Path(tmp)/'clip.mp4';file.write_bytes(raw)
        cmd=[imageio_ffmpeg.get_ffmpeg_exe(),'-nostdin','-hide_banner','-protocol_whitelist','file','-f','mov','-threads','1','-max_pixels','10000000','-i',str(file)]
        meta=subprocess.run(cmd,stderr=subprocess.PIPE,timeout=8).stderr
        match=re.search(rb'Duration: (\d+):(\d+):([\d.]+)',meta)
        if not match:raise MediaError('无法识别 MP4 时长，请重新导出视频')
        h,m,s=map(float,match.groups());duration=h*3600+m*60+s
        if not 0<duration<=600:raise MediaError('抽帧支持 10 分钟以内的视频，请分段上传')
        step=max(duration/36,0.08)
        subprocess.run(cmd+['-an','-sn','-vf',f'fps=1/{step}:round=up,scale=640:640:force_original_aspect_ratio=decrease','-threads','1','-frames:v','36',str(Path(tmp)/'%03d.jpg')],timeout=65,check=True,stderr=subprocess.DEVNULL)
        parts=[]
        for i,p in enumerate(sorted(Path(tmp).glob('*.jpg'))):
            parts.extend([dict(type='text',text=f'约 {step*i:.2f} 秒'),photo(p.read_bytes())])
        if not parts:raise MediaError('未提取到有效画面')
        return parts

def checked_reply(label,reply):
    # A request for missing input is not a completed analysis or a handoff.
    missing=re.search(r'(?:没有收到|未收到|看不到|无法看到|无法读取|没看到|没有看到|无法查看|未能读取|无法访问|未提供).{0,16}(?:画面|视频|附件|图片)|(?:请|需要你|麻烦).{0,14}(?:上传|发送|发给我|发来|提供).{0,12}(?:视频|原片|截图|关键帧)|(?:please (?:upload|send)|cannot see|can.t see|did not receive).{0,30}(?:video|frames|images)',reply,re.I)
    evidence=re.search(r'(?:第.{1,3}帧|[0-9]+(?:[.][0-9]+)?\s*秒|[0-9]{1,2}:[0-9]{2}|根据.{0,8}(?:截图|采样|静帧|图片|画面)|画面中|镜头中|从.{0,8}(?:图片|画面|截图).{0,6}(?:看|判断))',reply)
    if missing and not evidence and len(reply)<900:
        raise MediaError('视频已保存在本会话，模型未给出可核实的画面分析。无需重新上传。请检查当前模型连接是否支持图片，或换用视觉模型后引用已保存的视频。未自动重试。')
    return label+chr(10)+reply

def answer(call,key,model,prompt,asset,*,progress=lambda stage:None,protocol='chat'):
    if not asset:return call(key,model,prompt)
    mime,raw=asset
    def invoke(parts,guide):
        content=[dict(type='text',text=prompt[-1]['content']+'\n'+guide)]+parts
        return call(key,model,prompt[:-1]+[dict(role='user',content=content)])
    with slots:
        try:
            if mime.startswith('image/'):
                progress('正在分析图片')
                return '图片分析\n'+invoke([photo(raw)],'根据所附图片回答。')
            # Chat-compatible proxies may accept video_url but drop it silently.
            # Keep ordinary image parts in the same request, not a second paid call.
            parts=None
            if protocol!='gemini':
                progress('正在按时间顺序提取画面')
                parts=frames(raw)
            if protocol in ('chat','gemini'):
                video=dict(type='video_url',video_url=dict(url=encode(mime,raw)))
                support=[]
                if parts:
                    count=len(parts)//2
                    indices=sorted({round(i*(count-1)/11) for i in range(12)})
                    for i in indices:support.extend(parts[2*i:2*i+2])
                guide='直接分析本次附件，不需要打开分享链接。按时间描述可见动作与变化。'
                if support:guide+='若无法读取原视频，依据随附的带时间标记的图片回答，说明采样局限，不推测声音或帧间动作。'
                try:
                    progress('正在提交原视频和采样画面' if support else '正在提交原视频并等待分析结果')
                    reply=invoke([*support,video],guide)
                    label='已提交原视频'+(f'及 {len(support)//2} 张采样画面' if support else '')
                    return checked_reply(label,reply)
                except UnsupportedVideo:
                    if parts is None:
                        progress('正在按时间顺序提取画面')
                        parts=frames(raw)
            progress(f'正在分析 {len(parts)//2} 帧画面')
            reply=invoke(parts,'以下是本次视频的时间采样画面。直接分析所见，无需打开链接。说明采样盲区，不推测音频和帧间动作。')
            return checked_reply(f'时序抽帧 · {len(parts)//2} 帧 · 不含声音',reply)
        except (subprocess.SubprocessError,OSError) as exc:
            if isinstance(exc,subprocess.SubprocessError) or isinstance(exc,OSError) and exc.__class__ is OSError and exc.errno is None:raise MediaError('媒体解码失败，请检查文件，使用 JPG、PNG 或标准 MP4') from exc
            raise
