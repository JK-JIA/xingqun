FROM python:3.13-slim
WORKDIR /srv
RUN pip install --no-cache-dir -i https://mirrors.aliyun.com/pypi/simple/ cryptography imageio-ffmpeg pillow
COPY skills/ ./skills/
COPY skillbook.py server.py douyin.py provider.py vision.py crew.py ui.js index.html ./
USER 10001:10001
CMD ["python","-B","server.py"]
