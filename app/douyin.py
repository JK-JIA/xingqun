"""Public share pages only. Keep the original media URL unmodified; no credentials or paid fallback."""
import http.client, json, re, time, threading, tempfile, subprocess
from contextlib import closing
from pathlib import Path
from urllib.parse import urljoin, urlsplit, urlunsplit
from provider import Fault, require, connection

SHARE=re.compile(r'(?<![a-zA-Z0-9_./?=&%:-])https://(?:v\.douyin\.com/[a-zA-Z0-9_-]{3,80}|(?:(?:www\.|m\.)?douyin\.com/video|(?:www\.)?iesdouyin\.com/share/video)/[0-9]{12,22})/?(?=$|[?#\s，。！？：；、,;!）)\]】>”\u4e00-\u9fff])',re.I)
WORK=re.compile(r'/(?:share/)?video/([0-9]{12,22})/?$')
PAGE={'v.douyin.com','www.douyin.com','douyin.com','m.douyin.com','www.iesdouyin.com','iesdouyin.com'}
MEDIA={'aweme.snssdk.com','www.iesdouyin.com','www.douyin.com','aweme-hl.snssdk.com'}
LIMIT=32*1024**2
UA='Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
slots=threading.BoundedSemaphore(2)

def extract(body):
    links=list(dict.fromkeys(m[0].rstrip('/')+'/' for m in SHARE.finditer(body)))
    require(len(links)<=1,'每次请分析一个抖音作品，多个链接请分开发送')
    if not links and re.search(r'https?://(?:v\.douyin\.com/|(?:www\.)?douyin\.com/video/|(?:www\.)?iesdouyin\.com/share/video/)',body,re.I):
        raise Fault('无法识别作品链接，请重新复制完整的 HTTPS 抖音分享链接')
    return links[0] if links else None

def checked(url,media):
    require(isinstance(url,str) and 0<len(url)<8192 and url.isascii() and not re.search(r'[\s\x00-\x1f\x7f\\]',url),'分享地址格式无效')
    a=urlsplit(url);host=a.hostname or ''
    require(a.scheme=='https' and a.netloc.lower()==host and not a.fragment,'只支持可信 HTTPS 地址')
    if media:
        require((host in MEDIA and a.path.startswith('/aweme/v1/play')) or host.endswith(('.douyinvod.com','.ixigua.com')),'抖音媒体来源暂不支持')
    else:require(host in PAGE,'分享链接未跳到抖音作品页')
    return a

def fetch(url,deadline,mode):
    media=mode=='media';cap=LIMIT if media else 2_500_000
    for _ in range(6):
        a=checked(url,media)
        if mode=='resolve':
            match=WORK.fullmatch(a.path)
            if match and a.hostname!='v.douyin.com':return match[1]
        left=deadline-time.monotonic();require(left>0,'抖音读取超时')
        try:conn,_=connection('https://'+a.hostname)
        except Fault:raise Fault('抖音域名暂时不可用，请稍后再试') from None
        with closing(conn):
            conn.timeout=min(9,left)
            conn.request('GET',urlunsplit(('','',a.path or '/',a.query,'')),headers={'User-Agent':UA,'Accept-Encoding':'identity','Referer':'https://www.iesdouyin.com/'})
            r=conn.getresponse()
            if r.status in (301,302,303,307,308):
                loc=r.getheader('Location');require(loc,'分享链接跳转不完整');url=urljoin(url,loc);continue
            require(r.status==200,'抖音未提供公开访问，作品可能受限或已失效')
            require(mode!='resolve','短链接没有指向可识别的视频作品')
            mime=(r.getheader('Content-Type') or '').split(';')[0].lower().strip()
            require(mime in (('video/mp4','application/octet-stream') if media else ('text/html',)), '未取得有效的抖音视频或分享页')
            size=r.getheader('Content-Length');error='视频超过 32 MB，请分段上传' if media else '分享页过大'
            if size is not None:require(0<int(size)<=cap,error)
            data=bytearray()
            while True:
                remaining=deadline-time.monotonic();require(remaining>0,'读取视频超时')
                if conn.sock:conn.sock.settimeout(min(remaining,9))
                chunk=r.read1(min(65536,cap-len(data)+1))
                if not chunk:break
                data.extend(chunk);require(len(data)<=cap,error)
            require(not size or int(size)==len(data),'抖音视频传输不完整')
            return bytes(data)
    raise Fault('分享页跳转次数过多')

def parse(page,wid):
    text=page.decode('utf8','replace');m=re.search(r'window\._ROUTER_DATA\s*=\s*',text)
    require(m,'抖音页面未公开视频数据，可能需要登录或作品已失效')
    data=json.JSONDecoder().raw_decode(text[m.end():])[0]
    items=[item for slot in data['loaderData'].values() if isinstance(slot,dict) for item in (slot.get('videoInfoRes') or {}).get('item_list',[]) if str(item.get('aweme_id'))==wid]
    require(len(items)==1,'未匹配到同一作品的视频，请核对链接')
    item=items[0];status=item.get('status') or {};ctrl=item.get('video_control') or {}
    require(not any(obj.get(k) for obj in (item,status,ctrl) for k in ('prevent_download','is_private','is_delete','is_prohibited','private_status')) and all(obj.get(k,True) for obj in (item,status,ctrl) for k in ('allow_download','can_download')) and not item.get('images'),'该作品限制下载或不是公开视频')
    urls=(item.get('video') or {}).get('play_addr',{}).get('url_list',[])
    require(urls and isinstance(urls,list),'作品没有提供公开播放地址')
    ms=item['video'].get('duration')
    return urls[0], (round(ms/1000,3) if type(ms) in (int,float) and 0<ms<=600000 else None)

def verify(blob):
    import imageio_ffmpeg
    require(12<=len(blob)<=LIMIT and blob[4:8]==b'ftyp','未取到有效 MP4，已停止分析')
    with tempfile.TemporaryDirectory() as tmp:
        path=Path(tmp)/'check.mp4';path.write_bytes(blob)
        cmd=[imageio_ffmpeg.get_ffmpeg_exe(),'-nostdin','-hide_banner','-loglevel','error','-xerror','-protocol_whitelist','file','-f','mov','-max_pixels','10000000','-threads','1','-i',str(path),'-map','0:v:0','-an','-sn','-t','601','-progress','pipe:1','-nostats','-f','null','-']
        result=subprocess.run(cmd,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=45)
        times=re.findall(rb'(?m)^out_time_us=(\d+)',result.stdout)
        require(result.returncode==0 and times and int(times[-1])>0,'视频无法正常解码，请改用可播放的 MP4')
        seconds=int(times[-1])/1e6;require(seconds<=600,'视频超过 10 分钟，请分段上传')
        return round(seconds,2)

def obtain(link,*,progress=lambda stage:None):
    require(slots.acquire(blocking=False),'视频读取繁忙，请稍后再试')
    try:
        deadline=time.monotonic()+35
        wid=fetch(link,deadline,'resolve')
        page=fetch('https://www.iesdouyin.com/share/video/'+wid+'/',deadline,'page')
        src,declared=parse(page,wid)
        progress('正在获取抖音视频')
        blob=fetch(src,deadline,'media')
        progress('正在检查视频能否播放')
        actual=verify(blob)
        require(not declared or actual+1.0>=declared,'取回的视频比作品短，可能不完整')
        return wid,blob,actual,declared
    except Fault:raise
    except (OSError,subprocess.SubprocessError,http.client.HTTPException):raise Fault('抖音网络或解码超时，请稍后再试或上传 MP4') from None
    except (TypeError,KeyError,IndexError,AttributeError,ValueError,RecursionError):raise Fault('抖音页面内容不完整，请重新分享或上传 MP4') from None
    finally:slots.release()
